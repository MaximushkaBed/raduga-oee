"""Чтение и запись предложений по доступным остановкам в транзакции вызывающего кода."""

from collections.abc import Collection

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.db.models.accounts import User
from app.db.models.investigations import HumanProposal, MasterDecision
from app.db.models.shifts import StopEvent
from app.db.types import utcnow


def active_counts(db: Session, event_ids: Collection[str]) -> dict[str, int]:
    """Число действующих предложений по остановкам. Остановки без предложений отсутствуют в результате."""
    if not event_ids:
        return {}
    rows = db.execute(
        select(HumanProposal.event_id, func.count())
        .where(HumanProposal.event_id.in_(event_ids), HumanProposal.withdrawn_at.is_(None))
        .group_by(HumanProposal.event_id)
    )
    return dict(rows.all())


def has_active_at_revision(db: Session, event_id: str, revision: int) -> bool:
    """Есть ли действующее предложение, поданное после указанной версии решения мастера."""
    proposals = select(HumanProposal.id).where(
        HumanProposal.event_id == event_id,
        HumanProposal.decision_revision == revision,
        HumanProposal.withdrawn_at.is_(None),
    )
    return db.scalar(select(proposals.exists()))


def proposal_by_request(db: Session, event_id: str, author_id: str, key: str) -> HumanProposal | None:
    """Первоначальное предложение по ключу повтора автора, включая уже отозванное."""
    return db.scalar(
        select(HumanProposal).where(
            HumanProposal.event_id == event_id,
            HumanProposal.author_user_id == author_id,
            HumanProposal.idempotency_key == key,
        )
    )


def proposal_for_event(db: Session, event_id: str, proposal_id: str) -> HumanProposal | None:
    """Возвращает предложение только в пределах указанной остановки."""
    return db.scalar(select(HumanProposal).where(HumanProposal.id == proposal_id, HumanProposal.event_id == event_id))


def list_for_event(db: Session, event_id: str) -> list[HumanProposal]:
    """Предложения к одной доступной остановке, в порядке подачи."""
    rows = db.scalars(
        select(HumanProposal)
        .where(HumanProposal.event_id == event_id)
        .order_by(HumanProposal.created_at, HumanProposal.id)
    )
    return list(rows)


def queue_proposal_revision(db: Session, events: Select[tuple[StopEvent]]) -> int:
    """Подача и первый отзыв увеличивают счётчик видимой очереди на один, повтор оставляет его прежним."""
    return db.scalar(
        select(func.count(HumanProposal.id) + func.count(HumanProposal.withdrawn_at)).where(
            HumanProposal.event_id.in_(events.with_only_columns(StopEvent.id))
        )
    )


def lock_event(db: Session, event_id: str) -> str | None:
    """Удерживает строку остановки до конца транзакции, чтобы сериализовать предложение с решением мастера."""
    return db.scalar(select(StopEvent.id).where(StopEvent.id == event_id).with_for_update())


def create(
    db: Session,
    *,
    event_id: str,
    author: User,
    roles: list[str],
    category: str,
    comment: str | None,
    evidence: list[dict],
    key: str | None,
) -> HumanProposal:
    """Сохраняет предложение со снимком версии решения под уже взятой блокировкой остановки."""
    revision = db.scalar(
        select(func.coalesce(func.max(MasterDecision.revision), 0)).where(MasterDecision.event_id == event_id)
    )
    row = HumanProposal(
        event_id=event_id,
        author=author,
        author_roles=roles,
        decision_revision=revision,
        category=category,
        comment=comment,
        evidence=evidence,
        idempotency_key=key,
    )
    db.add(row)
    return row


def withdraw(row: HumanProposal) -> bool:
    """Отмечает первый отзыв под блокировкой остановки. Повтор сохраняет время первого отзыва."""
    if row.withdrawn_at is not None:
        return False
    row.withdrawn_at = utcnow()
    return True
