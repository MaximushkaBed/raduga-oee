"""Чтение и запись предложений по доступным остановкам в транзакции вызывающего кода."""

from collections import defaultdict
from collections.abc import Collection
from dataclasses import dataclass

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.db.crud.decisions import EventDecisions
from app.db.models.accounts import User
from app.db.models.investigations import HumanProposal
from app.db.models.shifts import StopEvent


def active_counts_by_revision(db: Session, event_ids: Collection[str]) -> dict[str, dict[int, int]]:
    """Число действующих предложений каждой остановки по ревизиям, при которых они поступили."""
    if not event_ids:
        return {}
    rows = db.execute(
        select(HumanProposal.event_id, HumanProposal.decision_revision, func.count())
        .where(HumanProposal.event_id.in_(event_ids), HumanProposal.is_active)
        .group_by(HumanProposal.event_id, HumanProposal.decision_revision)
    )
    counts = defaultdict(dict)
    for event_id, revision, count in rows:
        counts[event_id][revision] = count
    return dict(counts)


def queue_proposal_revision(db: Session, events: Select[tuple[StopEvent]]) -> int:
    """Подача и первый отзыв увеличивают счётчик видимой очереди на один, повтор оставляет его прежним."""
    return db.scalar(
        select(func.count(HumanProposal.id) + func.count(HumanProposal.withdrawn_at)).where(
            HumanProposal.event_id.in_(events.with_only_columns(StopEvent.id))
        )
    )


@dataclass(frozen=True, slots=True)
class EventProposals:
    """Предложения одной остановки. Объект использует сессию и транзакцию вызывающей команды."""

    db: Session
    event_id: str

    def _rows(self) -> Select[tuple[HumanProposal]]:
        return select(HumanProposal).where(HumanProposal.event_id == self.event_id)

    def has_active_at_revision(self, revision: int) -> bool:
        """Есть ли действующее предложение, поданное после указанной версии решения."""
        rows = self._rows().where(HumanProposal.decision_revision == revision, HumanProposal.is_active)
        return self.db.execute(select(rows.exists())).scalar_one()

    def by_request(self, author_id: str, key: str) -> HumanProposal | None:
        """Находит исходное предложение автора по ключу повтора, включая уже отозванное."""
        return self.db.scalar(
            self._rows().where(HumanProposal.author_user_id == author_id, HumanProposal.idempotency_key == key)
        )

    def get(self, proposal_id: str) -> HumanProposal | None:
        """Ищет предложение только среди записей этой остановки."""
        return self.db.scalar(self._rows().where(HumanProposal.id == proposal_id))

    def history(self) -> list[HumanProposal]:
        """Возвращает историю остановки в устойчивом порядке подачи."""
        return list(self.db.scalars(self._rows().order_by(HumanProposal.created_at, HumanProposal.id)))

    def create(
        self,
        *,
        author: User,
        roles: list[str],
        category: str,
        comment: str | None,
        evidence: list[dict],
        key: str | None,
    ) -> HumanProposal:
        """Сохраняет предложение со снимком версии решения под уже взятой блокировкой остановки."""
        revision = EventDecisions(self.db, self.event_id).current_revision()
        row = HumanProposal(
            event_id=self.event_id,
            author=author,
            author_roles=roles,
            decision_revision=revision,
            category=category,
            comment=comment,
            evidence=evidence,
            idempotency_key=key,
        )
        self.db.add(row)
        return row
