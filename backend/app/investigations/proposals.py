"""Человеческие предложения причины остановки и их основания на момент подачи."""

from collections.abc import Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.models.investigations import HumanProposal
from app.db.models.shifts import StopEvent
from app.investigations.evidence import evidence_for
from app.investigations.policy import DecisionError


def proposal_dict(proposal: HumanProposal) -> dict:
    """Данные для автора и мастера, включая исходную версию выбранной заметки."""
    return {
        "id": proposal.id,
        "category": proposal.category,
        "comment": proposal.comment,
        "evidence": proposal.evidence,
        "author": proposal.author.display_name,
        "created_at": iso(proposal.created_at),
    }


def list_proposals(db: Session, event_id: str) -> list[dict]:
    """Предложения к одной доступной остановке, в порядке подачи."""
    rows = db.scalars(
        select(HumanProposal)
        .where(HumanProposal.event_id == event_id)
        .order_by(HumanProposal.created_at, HumanProposal.id)
    )
    return [proposal_dict(row) for row in rows]


def _reference_key(record: dict) -> tuple[str, str, int]:
    """Номер записи уникален внутри вида свидетельства; у заметки существенна и её версия."""
    return record["kind"], record["record_id"], record.get("revision", 0)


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
    locked = db.scalar(select(StopEvent.id).where(StopEvent.id == event.id).with_for_update())
    ctx = refresh_context()
    if locked is None or not ctx.can("production.read", event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    ctx.require("decisions.propose", event.shift.machine.external_id)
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
            return proposal_dict(previous), True
    snapshot = []
    if refs:
        available = {_reference_key(record): record["text"] for record in evidence_for(db, event)}
        chosen = set(keys)
        if len(chosen) != len(keys) or not chosen.issubset(available):
            raise DecisionError("invalid_evidence", "Выберите действующие свидетельства этой остановки без повторов.")
        # Карточка содержит текст, который видел автор, даже если заметку потом исправили.
        snapshot = [{**ref, "text": available[_reference_key(ref)]} for ref in refs]
    proposal = HumanProposal(
        event_id=event.id, author=ctx.user, category=category, comment=comment, evidence=snapshot, idempotency_key=key
    )
    db.add(proposal)
    db.commit()
    return proposal_dict(proposal), False
