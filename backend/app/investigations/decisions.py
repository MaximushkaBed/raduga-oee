"""Решение мастера о причине остановки (ADR-0006): версии, оптимистическая блокировка, идемпотентность.

Решение не переписывается, а добавляется новой версией; устаревшая ожидаемая версия даёт 409
version_conflict. Проверки версии и повтора выполняются под блокировкой строки остановки.
Минуты по причинам считает app.shifts.metrics, здесь они не дублируются.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import StopEvent
from app.investigations.assessments import latest_assessment
from app.investigations.decision_queries import current_decision, decision_response
from app.investigations.evidence import evidence_hash
from app.investigations.policy import CATEGORY_TITLES, DecisionError


@dataclass(frozen=True)
class ConfirmDecision:
    """Выбор мастера и версия решения, которую он видел при открытии остановки."""

    category: str
    comment: str | None
    expected_version: int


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
    locked_id = db.scalar(
        select(StopEvent.id).where(StopEvent.id == event.id, StopEvent.organization_id == ctx.org.id).with_for_update()
    )
    if locked_id is None:
        raise DecisionError("not_found", "Событие не найдено.")
    # Пока второй мастер ждал первого, его сессия или назначение могли измениться.
    active = refresh_context()
    if not active.can("production.read", event.shift.machine.external_id):
        raise DecisionError("not_found", "Событие не найдено.")
    active.require("decisions.confirm", event.shift.machine.external_id)
    previous = _find_replay(db, event, active.user.id, command, idempotency_key)
    applied = previous or _append_decision(db, event, active.user.id, command, idempotency_key)
    response = decision_response(db, event, applied.revision, replayed=previous is not None)
    db.commit()
    return response


def _find_replay(
    db: Session, event: StopEvent, author_id: str, command: ConfirmDecision, idempotency_key: str | None
) -> MasterDecision | None:
    """Возвращает применённую команду автора. Повторное использование ключа с иным вводом даёт конфликт."""
    if idempotency_key is None:
        return None
    previous = db.scalar(
        select(MasterDecision).where(
            MasterDecision.event_id == event.id,
            MasterDecision.author_user_id == author_id,
            MasterDecision.idempotency_key == idempotency_key,
        )
    )
    if previous is not None:
        # Каждая принятая команда продвигала версию ровно на единицу, в том числе до этого обновления.
        if (command.category, command.comment, command.expected_version) != (
            previous.category,
            previous.comment,
            previous.revision - 1,
        ):
            raise DecisionError("idempotency_conflict", "С этим ключом уже принято другое решение.")
    return previous


def _append_decision(
    db: Session, event: StopEvent, author_id: str, command: ConfirmDecision, idempotency_key: str | None
) -> MasterDecision:
    """Проверяет версию под блокировкой остановки и добавляет запись в текущую транзакцию."""
    if command.category not in CATEGORY_TITLES:
        raise DecisionError("invalid_category", "Неизвестная категория причины.")
    current = current_decision(db, event)
    version = current.revision if current else 0
    if command.expected_version != version:
        raise DecisionError("version_conflict", "Запись изменилась. Обновите данные.", current_version=version)
    assessment = latest_assessment(db, event)
    usable_assessment = assessment if assessment and assessment.status not in ("running", "error") else None
    applied = MasterDecision(
        event_id=event.id,
        revision=version + 1,
        category=command.category,
        comment=command.comment,
        based_on_assessment_id=usable_assessment.id if usable_assessment else None,
        evidence_hash=evidence_hash(db, event),
        author_user_id=author_id,
        idempotency_key=idempotency_key,
    )
    db.add(applied)
    db.flush()
    return applied
