"""Поручение ремонтной службе. Переходы и длительность работы независимы от решения о причине и OEE."""

import logging
from collections.abc import Callable
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import forbidden, not_found, version_conflict
from app.db.crud import repairs as crud
from app.db.crud.investigations import lock_scoped_stop
from app.db.models.investigations import RepairStep
from app.db.models.shifts import StopEvent
from app.investigations.policy import DecisionError
from app.investigations.review import ShiftReview
from app.investigations.schemas import RepairCommand, RepairOrderOut
from app.observability import log_event

log = logging.getLogger(__name__)


@dataclass
class RepairOrder:
    """История одного поручения. Только принявший его сотрудник может записать результат."""

    steps: list[RepairStep] = field(default_factory=list)

    def check_transition(self, command: RepairCommand, actor_id: str) -> None:
        """Сверяет прочитанную версию и исполнителя до добавления перехода."""
        if command.expected_version != len(self.steps):
            raise version_conflict("Поручение изменилось. Обновите карточку.", {"current_version": len(self.steps)})
        if command.action == "close" and self.steps[1].actor_id != actor_id:
            raise forbidden("Закрыть поручение может принявший его наладчик.")

    def view(self, executor_id: str | None = None) -> RepairOrderOut:
        """Считает длительность ремонта между принятием и закрытием по часам сервера."""
        assigned, *later = self.steps
        accepted = later[0] if later else None
        closed = later[1] if len(later) == 2 else None
        return RepairOrderOut(
            event_id=assigned.event_id,
            decision_revision=assigned.decision_revision,
            version=len(self.steps),
            assigned_by=assigned.actor.display_name,
            assigned_at=assigned.created_at,
            assignee=accepted.actor.display_name if accepted else None,
            accepted_at=accepted.created_at if accepted else None,
            closed_at=closed.created_at if closed else None,
            result=closed.result if closed else None,
            repair_seconds=(closed.created_at - accepted.created_at).total_seconds() if closed and accepted else None,
            can_accept=executor_id is not None and not accepted,
            can_close=accepted is not None and not closed and accepted.actor_id == executor_id,
        )


def order_views(steps: list[RepairStep], executor_id: str | None = None) -> list[RepairOrderOut]:
    """Собирает версии поручений для карточки и истории станка, сначала последние назначения."""
    orders: dict[tuple[str, int], RepairOrder] = {}
    for step in steps:
        orders.setdefault((step.event_id, step.decision_revision), RepairOrder()).steps.append(step)
    return sorted(
        (order.view(executor_id) for order in orders.values()), key=lambda order: order.assigned_at, reverse=True
    )


def apply_repair(
    db: Session,
    ctx: OrgContext,
    event: StopEvent,
    revision: int,
    command: RepairCommand,
    key: str,
    refresh_context: Callable[[], OrgContext],
) -> RepairOrderOut:
    """Проверяет сессию после блокировки события и фиксирует переход с автором одним коммитом."""
    permission = "repairs.assign" if command.action == "assign" else "repairs.execute"
    ctx.require(permission, event.shift.machine.external_id)
    if lock_scoped_stop(db, event.id, ctx.org.id) is None:
        raise not_found("Событие не найдено.")
    active = refresh_context()
    machine = event.shift.machine.external_id
    if not active.can("production.read", machine):
        raise not_found("Событие не найдено.")
    active.require(permission, machine)
    steps = crud.event_steps(db, event.id)
    order = RepairOrder([step for step in steps if step.decision_revision == revision])
    actor = active.user
    previous = next((step for step in steps if step.actor_id == actor.id and step.request_key == key), None)
    new_version = command.expected_version + 1
    executor = actor.id if active.can("repairs.execute", machine) else None
    if previous:
        if (revision, new_version, command.result) != (previous.decision_revision, previous.version, previous.result):
            raise DecisionError("idempotency_conflict", "Этот ключ уже использован для другого перехода.")
        return order.view(executor)
    order.check_transition(command, actor.id)
    if command.action == "assign":
        review = ShiftReview.for_shift(db, event.shift_id)
        decision = review.decision_for(event.state_record_id)
        if not decision or decision.revision != revision or event.state_record_id not in review.confirmed_categories():
            raise version_conflict("Назначить ремонт можно по действующей подтверждённой версии решения.")
    step = RepairStep(
        event_id=event.id,
        decision_revision=revision,
        version=new_version,
        actor=actor,
        request_key=key,
        result=command.result,
    )
    crud.append_step(db, step)
    order.steps.append(step)
    db.commit()
    log_event(log, logging.INFO, "repair.transition", event_id=event.id, revision=revision, version=new_version)
    return order.view(executor)
