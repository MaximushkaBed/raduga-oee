"""Решение мастера о причине остановки (ADR-0006): версии, оптимистическая блокировка, идемпотентность.

Решение не переписывается, а добавляется новой версией; устаревшая ожидаемая версия даёт 409
version_conflict. Проверки версии и повтора выполняются под блокировкой строки остановки.
Минуты по причинам считает app.shifts.metrics, здесь они не дублируются.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum, auto

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.db.crud import investigations as investigations_crud
from app.db.crud.assessments import EventAssessments
from app.db.crud.decisions import EventDecisions
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import StopEvent
from app.investigations.decision_queries import decision_response
from app.investigations.evidence import evidence_hash
from app.investigations.policy import CATEGORY_TITLES, DecisionError
from app.observability import log_event

log = logging.getLogger(__name__)


class AssessmentDefault(Enum):
    """Старый клиент не присылал поле ссылки. Явный null означает ручное решение."""

    FROM_EVENT = auto()


@dataclass(frozen=True)
class ConfirmDecision:
    """Выбор мастера и версия решения, которую он видел при открытии остановки."""

    category: str
    expected_version: int
    comment: str | None = None
    based_on_assessment_id: str | None | AssessmentDefault = AssessmentDefault.FROM_EVENT
    expected_evidence_hash: str | None = None


def save_decision(
    db: Session,
    ctx: OrgContext,
    event: StopEvent,
    command: ConfirmDecision,
    *,
    idempotency_key: str | None,
    refresh_context: Callable[[], OrgContext],
) -> dict:
    """Сериализует команды одной остановки и возвращает ревизию команды и текущую сводку смены."""
    ctx.require("decisions.confirm", event.shift.machine.external_id)
    locked_id = investigations_crud.lock_scoped_stop(db, event.id, ctx.org.id)
    if locked_id is None:
        raise DecisionError("not_found", "Событие не найдено.")
    # Пока второй мастер ждал первого, его сессия или назначение могли измениться.
    active = refresh_context()
    if not active.can("production.read", event.shift.machine.external_id):
        raise DecisionError("not_found", "Событие не найдено.")
    active.require("decisions.confirm", event.shift.machine.external_id)
    decisions = EventDecisions(db, locked_id)
    previous = _find_replay(decisions, active.user.id, command, idempotency_key)
    applied = previous or _append_decision(decisions, event, active.user.id, command, idempotency_key)
    response = decision_response(db, event, applied, replayed=previous is not None)
    db.commit()
    if previous is None:
        log_event(log, logging.INFO, "decision.confirmed", event_id=locked_id, revision=applied.revision)
    return response


def _find_replay(
    decisions: EventDecisions, author_id: str, command: ConfirmDecision, idempotency_key: str | None
) -> MasterDecision | None:
    """Возвращает применённую команду автора. Повторное использование ключа с иным вводом даёт конфликт."""
    if idempotency_key is None:
        return None
    previous = decisions.by_request(author_id, idempotency_key)
    if previous is not None:
        # Каждая принятая команда продвигала версию ровно на единицу, в том числе до этого обновления.
        reference_changed = (
            command.based_on_assessment_id is not AssessmentDefault.FROM_EVENT
            and command.based_on_assessment_id != previous.based_on_assessment_id
        )
        if command.expected_evidence_hash is not None and command.expected_evidence_hash != previous.evidence_hash:
            raise DecisionError("idempotency_conflict", "С этим ключом уже принято решение по другим свидетельствам.")
        if reference_changed or (command.category, command.comment, command.expected_version) != (
            previous.category,
            previous.comment,
            previous.revision - 1,
        ):
            raise DecisionError("idempotency_conflict", "С этим ключом уже принято другое решение.")
    return previous


def _assessment_reference(db: Session, event: StopEvent, command: ConfirmDecision) -> str | None:
    """Явную ссылку проверяем в границах остановки. У старого клиента сохраняем прежний выбор сервера."""
    reference = command.based_on_assessment_id
    assessments = EventAssessments(db, event.id)
    if reference is AssessmentDefault.FROM_EVENT:
        return assessments.decision_reference()
    if reference is None:
        return None
    assessment_id = assessments.decision_reference(reference)
    if assessment_id is None:
        raise DecisionError("invalid_assessment", "Выберите завершённую оценку этой остановки.")
    return assessment_id


def _append_decision(
    decisions: EventDecisions, event: StopEvent, author_id: str, command: ConfirmDecision, idempotency_key: str | None
) -> MasterDecision:
    """Проверяет версию под блокировкой остановки и добавляет запись в текущую транзакцию."""
    if command.category not in CATEGORY_TITLES:
        raise DecisionError("invalid_category", "Неизвестная категория причины.")
    version = decisions.current_revision()
    if command.expected_version != version:
        raise DecisionError("version_conflict", "Запись изменилась. Обновите данные.", current_version=version)
    current_hash = evidence_hash(decisions.db, event)
    if command.expected_evidence_hash is not None and command.expected_evidence_hash != current_hash:
        log_event(log, logging.INFO, "decision.evidence_changed", event_id=event.id, revision=version)
        raise DecisionError(
            "evidence_changed",
            "Свидетельства изменились. Обновите карточку и проверьте записи.",
            current_version=version,
        )
    applied = decisions.append(
        revision=version + 1,
        category=command.category,
        comment=command.comment,
        based_on_assessment_id=_assessment_reference(decisions.db, event, command),
        evidence_hash=current_hash,
        author_user_id=author_id,
        idempotency_key=idempotency_key,
    )
    decisions.db.flush()
    return applied
