"""Решение мастера о причине остановки (ADR-0006): версии, оптимистическая блокировка, идемпотентность.

Решение не переписывается, а добавляется новой версией; устаревшая ожидаемая версия даёт 409
version_conflict. Здесь же правила «ждёт мастера» по сравнению решения с текущими свидетельствами.
Минуты по причинам считает app.shifts.metrics, здесь они не дублируются.
"""

from __future__ import annotations

from collections.abc import Callable

from fastapi import HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import _version_conflict, not_found
from app.core.timezone import iso
from app.db.models.investigations import CauseAssessment, MasterDecision, StopEvent
from app.db.models.shifts import Shift
from app.db.session import begin_sqlite_write
from app.investigations.assessments import CATEGORY_TITLES, latest_assessment
from app.investigations.evidence import evidence_hash
from app.shifts import metrics
from app.shifts.queries import shift_input


class DecisionIn(BaseModel):
    """Решение мастера; expected_version — версия решения, которую видел клиент (0 — решения не было)."""

    category: str
    comment: str | None = Field(default=None, max_length=1000)
    expected_version: int


def current_decision(db: Session, event: StopEvent) -> MasterDecision | None:
    """Действующее решение мастера — версия с наибольшим revision; None — решения нет."""
    return db.scalar(
        select(MasterDecision)
        .where(MasterDecision.event_id == event.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
    )


def review_status(
    decision: MasterDecision | None, assessment: CauseAssessment | None, current_evidence: str | None = None
) -> str:
    """Статус разбора события для очереди мастера.

    - confirmed — есть решение, свидетельства с тех пор не менялись;
    - needs_review — есть решение, но появились новые свидетельства (current_evidence — текущий evidence_hash);
    - needs_clarification — решения нет, а ИИ нашёл противоречие в записях;
    - pending — решения нет.
    """
    if decision is not None:
        # Новое свидетельство после решения не переписывает вердикт, но возвращает событие на пересмотр.
        if decision.evidence_hash and current_evidence and decision.evidence_hash != current_evidence:
            return "needs_review"
        return "confirmed"
    if assessment is not None and assessment.status == "needs_clarification":
        return "needs_clarification"
    return "pending"


def _shift_decisions(db: Session, shift: Shift):
    """Один запрос возвращает все остановки смены, включая те, по которым ещё нет решения."""
    latest_id = (
        select(MasterDecision.id)
        .where(MasterDecision.event_id == StopEvent.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )
    return db.execute(
        select(StopEvent, MasterDecision)
        .outerjoin(MasterDecision, MasterDecision.id == latest_id)
        .where(StopEvent.shift_id == shift.id)
    )


def _needs_review(db: Session, event: StopEvent, decision: MasterDecision | None) -> bool:
    """Новые свидетельства возвращают остановку на пересмотр. У старых решений отпечаток мог отсутствовать."""
    return decision is None or (
        decision.evidence_hash is not None and decision.evidence_hash != evidence_hash(db, event)
    )


def pending_count(db: Session, shift: Shift) -> int:
    """Количество остановок смены без решения или с изменившимися свидетельствами."""
    return sum(_needs_review(db, stop, decision) for stop, decision in _shift_decisions(db, shift))


def decision_dict(d: MasterDecision | None) -> dict | None:
    """Версия решения мастера для ответа API; based_on_assessment_id — оценка ИИ, которую мастер видел."""
    if d is None:
        return None
    return {
        "id": d.id,
        "revision": d.revision,
        "category": d.category,
        "category_title": CATEGORY_TITLES[d.category],
        "comment": d.comment,
        "author": d.author.display_name,
        "created_at": iso(d.created_at),
        "based_on_assessment_id": d.based_on_assessment_id,
    }


def save_decision(
    db: Session,
    ctx: OrgContext,
    event: StopEvent,
    command: DecisionIn,
    *,
    idempotency_key: str | None,
    refresh_context: Callable[[], OrgContext],
) -> dict:
    """Сериализует команды одной остановки и возвращает ревизию команды и текущую сводку смены."""
    ctx.require("decisions.confirm", event.shift.machine.external_id)
    begin_sqlite_write(db)
    locked_id = db.scalar(
        select(StopEvent.id).where(StopEvent.id == event.id, StopEvent.organization_id == ctx.org.id).with_for_update()
    )
    if locked_id is None:
        raise not_found("Событие не найдено.")
    # Пока второй мастер ждал первого, его сессия или назначение могли измениться.
    active = refresh_context()
    if not active.can("production.read", event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    active.require("decisions.confirm", event.shift.machine.external_id)
    comment = (command.comment or "").strip() or None
    previous = None
    if idempotency_key is not None:
        previous = db.scalar(
            select(MasterDecision).where(
                MasterDecision.event_id == event.id,
                MasterDecision.author_user_id == active.user.id,
                MasterDecision.idempotency_key == idempotency_key,
            )
        )
    if previous is not None:
        # Каждая принятая команда продвигала версию ровно на единицу, в том числе до этого обновления.
        if (command.category, comment, command.expected_version) != (
            previous.category,
            previous.comment,
            previous.revision - 1,
        ):
            raise HTTPException(
                409, {"code": "idempotency_conflict", "message": "С этим ключом уже принято другое решение."}
            )
        applied = previous
    else:
        if command.category not in CATEGORY_TITLES:
            raise HTTPException(422, {"code": "invalid_category", "message": "Неизвестная категория причины."})
        current = current_decision(db, event)
        version = current.revision if current else 0
        if command.expected_version != version:
            raise _version_conflict("Запись изменилась. Обновите данные.", {"current_version": version})
        assessment = latest_assessment(db, event)
        usable_assessment = assessment if assessment and assessment.status not in ("running", "error") else None
        applied = MasterDecision(
            event_id=event.id,
            revision=version + 1,
            category=command.category,
            comment=comment,
            based_on_assessment_id=usable_assessment.id if usable_assessment else None,
            evidence_hash=evidence_hash(db, event),
            author_user_id=active.user.id,
            idempotency_key=idempotency_key,
        )
        db.add(applied)
        db.flush()
    response = _decision_response(db, event, applied.revision, replayed=previous is not None)
    db.commit()
    return response


def _decision_response(db: Session, event: StopEvent, applied_revision: int, *, replayed: bool) -> dict:
    """Ревизия команды неизменна. Категории и счётчик пересмотра учитывают действующие решения смены."""
    shift = event.shift
    calc = metrics.compute(shift_input(db, shift, with_cycles=False))
    stops = []
    pending = 0
    current = None
    for stop, decision in _shift_decisions(db, shift):
        if stop.id == event.id:
            current = decision
        stops.append(((stop.end - stop.start).total_seconds(), decision.category if decision else None))
        if _needs_review(db, stop, decision):
            pending += 1
    return {
        "decision": decision_dict(current),
        "applied_revision": applied_revision,
        "replayed": replayed,
        "pending_count": pending,
        "downtime_by_category_seconds": metrics.category_minutes(stops),
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }
