"""Человеческие предложения причины остановки и их основания на момент подачи."""

import logging
from collections.abc import Callable

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext, role_titles
from app.core.errors import forbidden, not_found
from app.core.timezone import iso
from app.db.models.investigations import HumanProposal, MasterDecision
from app.db.models.shifts import StopEvent
from app.db.types import utcnow
from app.investigations.evidence import evidence_for
from app.investigations.policy import DecisionError
from app.observability import log_event

log = logging.getLogger(__name__)


def proposal_dict(proposal: HumanProposal, editor_id: str | None) -> dict:
    """Данные для автора и мастера, включая исходную версию выбранной заметки."""
    return {
        "id": proposal.id,
        "category": proposal.category,
        "comment": proposal.comment,
        "evidence": proposal.evidence,
        "author": proposal.author.display_name,
        "can_withdraw": proposal.withdrawn_at is None and proposal.author_user_id == editor_id,
        "withdrawn_at": iso(proposal.withdrawn_at),
        "author_roles": [role_titles().get(r, r) for r in proposal.author_roles]
        if proposal.author_roles is not None
        else None,
        "created_at": iso(proposal.created_at),
    }


def list_proposals(db: Session, event_id: str, editor_id: str | None) -> list[dict]:
    """Предложения к одной доступной остановке, в порядке подачи."""
    rows = db.scalars(
        select(HumanProposal)
        .where(HumanProposal.event_id == event_id)
        .order_by(HumanProposal.created_at, HumanProposal.id)
    )
    return [proposal_dict(row, editor_id) for row in rows]


def queue_proposal_revision(db: Session, event_ids) -> int:
    """Подача и первый отзыв увеличивают счётчик видимой очереди на один, повтор оставляет его прежним."""
    return db.scalar(
        select(func.count(HumanProposal.id) + func.count(HumanProposal.withdrawn_at)).where(
            HumanProposal.event_id.in_(event_ids)
        )
    )


def _reference_key(record: dict) -> tuple[str, str, int]:
    """Номер записи уникален внутри вида свидетельства; у заметки существенна и её версия."""
    return record["kind"], record["record_id"], record.get("revision", 0)


def _lock_for_proposal(db: Session, event: StopEvent, refresh_context: Callable[[], OrgContext]) -> OrgContext:
    """Сериализует запись с командой мастера и перепроверяет доступ после ожидания."""
    locked = db.scalar(select(StopEvent.id).where(StopEvent.id == event.id).with_for_update())
    ctx = refresh_context()
    if locked is None or not ctx.can("production.read", event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    ctx.require("decisions.propose", event.shift.machine.external_id)
    return ctx


def submit_proposal(
    db: Session,
    event: StopEvent,
    refresh_context: Callable[[], OrgContext],
    *,
    category: str,
    comment: str | None,
    evidence: list[dict],
    key: str | None,
) -> tuple[dict, bool]:
    """Записать предложение один раз для ключа автора. Повтор возвращает первоначальные основания."""
    ctx = _lock_for_proposal(db, event, refresh_context)
    # Порядок ссылок не меняет содержание команды. Вид и ревизия различают одноимённые исходные записи.
    refs = sorted(evidence, key=_reference_key)
    keys = [_reference_key(ref) for ref in refs]
    if refs:
        ctx.require("evidence.read", event.shift.machine.external_id)
    if key is not None:
        previous = db.scalar(
            select(HumanProposal).where(
                HumanProposal.event_id == event.id,
                HumanProposal.author_user_id == ctx.user.id,
                HumanProposal.idempotency_key == key,
            )
        )
        if previous is not None:
            if (category, comment, keys) != (
                previous.category,
                previous.comment,
                [_reference_key(r) for r in previous.evidence],
            ):
                raise DecisionError("idempotency_conflict", "С этим ключом уже сохранено другое предложение.")
            return proposal_dict(previous, ctx.user.id), True
    snapshot = []
    if refs:
        available = {_reference_key(record): record["text"] for record in evidence_for(db, event)}
        chosen = set(keys)
        if len(chosen) != len(keys) or not chosen.issubset(available):
            raise DecisionError("invalid_evidence", "Выберите действующие свидетельства этой остановки без повторов.")
        # Карточка содержит текст, который видел автор, даже если заметку потом исправили.
        snapshot = [{**ref, "text": available[_reference_key(ref)]} for ref in refs]
    proposal = HumanProposal(
        author_roles=ctx.roles_for("decisions.propose", event.shift.machine.external_id),
        decision_revision=db.scalar(
            select(func.coalesce(func.max(MasterDecision.revision), 0)).where(MasterDecision.event_id == event.id)
        ),
        event_id=event.id,
        author=ctx.user,
        category=category,
        comment=comment,
        evidence=snapshot,
        idempotency_key=key,
    )
    db.add(proposal)
    db.commit()
    log_event(log, logging.INFO, "proposal.created", proposal_id=proposal.id, event_id=event.id)
    return proposal_dict(proposal, ctx.user.id), False


def withdraw_proposal(
    db: Session, event: StopEvent, proposal_id: str, refresh_context: Callable[[], OrgContext]
) -> dict:
    """Отозвать своё предложение под блокировкой остановки, сохраняя историю и время первого отзыва."""
    ctx = _lock_for_proposal(db, event, refresh_context)
    row = db.scalar(select(HumanProposal).where(HumanProposal.id == proposal_id, HumanProposal.event_id == event.id))
    if row is None:
        raise not_found("Предложение не найдено.")
    if row.author_user_id != ctx.user.id:
        raise forbidden("Отозвать предложение может только его автор.")
    if row.withdrawn_at is None:
        row.withdrawn_at = utcnow()
        db.commit()
        log_event(log, logging.INFO, "proposal.withdrawn", proposal_id=row.id, event_id=event.id)
    return proposal_dict(row, ctx.user.id)
