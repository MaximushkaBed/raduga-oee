"""Версии решений мастера по остановкам. Транзакцией и правами управляет вызывающая команда."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Select, func, select, true, tuple_
from sqlalchemy.orm import Session, lazyload

from app.db.models.investigations import MasterDecision
from app.db.models.shifts import ControllerMessage, Shift, StopEvent


def _latest_id_for_stop():
    return (
        select(MasterDecision.id)
        .where(MasterDecision.event_id == StopEvent.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )


@dataclass(frozen=True, slots=True)
class HistoricalDecision:
    """Кандидат из того же источника и станка до проверки актуальности вердикта."""

    event_id: str
    start: datetime
    shift_id: str
    shift: str
    decision: MasterDecision
    message: str


def matching_history_page(
    db: Session, event: StopEvent, *, before: tuple[datetime, str] | None, limit: int
) -> list[HistoricalDecision]:
    """Предыдущие закрытые остановки с тем же сообщением и последним решением, от новых к старым."""
    message = ControllerMessage
    normalized = func.lower(func.btrim(func.regexp_replace(message.message, r"\s+", " ", "g")))
    current_messages = (
        select(normalized)
        .where(
            message.shift_id == event.shift_id, message.time >= event.start, message.time < event.end, normalized != ""
        )
        .correlate(None)
    )
    # Если два сообщения совпали, одной остановке соответствует одна ссылка с первым совпадением.
    matched = (
        select(message.message)
        .where(
            message.shift_id == StopEvent.shift_id,
            message.time >= StopEvent.start,
            message.time < StopEvent.end,
            normalized.in_(current_messages),
        )
        .order_by(message.time, message.record_id)
        .limit(1)
        .correlate(StopEvent)
        .lateral()
    )
    query = (
        select(
            StopEvent.id,
            StopEvent.start,
            Shift.id.label("shift_id"),
            Shift.external_id.label("shift"),
            MasterDecision,
            matched.c.message,
        )
        .select_from(StopEvent)
        .join(StopEvent.shift)
        .join(MasterDecision, MasterDecision.id == _latest_id_for_stop())
        .join(matched, true())
        .options(lazyload(MasterDecision.author))
        .where(
            StopEvent.organization_id == event.organization_id,
            StopEvent.source_id == event.source_id,
            Shift.machine_id == event.shift.machine_id,
            StopEvent.end <= event.start,
        )
    )
    if before is not None:
        query = query.where(tuple_(StopEvent.start, StopEvent.id) < before)
    page = query.order_by(StopEvent.start.desc(), StopEvent.id.desc()).limit(limit)
    return [HistoricalDecision(*row) for row in db.execute(page)]


def latest_decisions(db: Session, shift_ids: Collection[str]) -> list[tuple[StopEvent, MasterDecision | None]]:
    """Все остановки указанных смен с действующим решением (наибольший revision) или None, если решения нет.

    Один SELECT к stop_events и master_decisions на весь набор, порядок — по смене и началу остановки.
    Пустой набор смен не обращается к БД.
    """
    if not shift_ids:
        return []
    rows = db.execute(
        select(StopEvent, MasterDecision)
        .outerjoin(MasterDecision, MasterDecision.id == _latest_id_for_stop())
        .where(StopEvent.shift_id.in_(list(shift_ids)))
        .order_by(StopEvent.shift_id, StopEvent.start)
    )
    return [(stop, decision) for stop, decision in rows]


def latest_for_events(db: Session, event_ids: Collection[str]) -> dict[str, MasterDecision]:
    """Действующие решения доступных остановок очереди. Остановки без решения отсутствуют в результате."""
    if not event_ids:
        return {}
    rows = db.scalars(
        select(MasterDecision)
        .select_from(StopEvent)
        .join(MasterDecision, MasterDecision.id == _latest_id_for_stop())
        .where(StopEvent.id.in_(event_ids))
    )
    return {row.event_id: row for row in rows}


@dataclass(frozen=True, slots=True)
class EventDecisions:
    """История вердиктов одной остановки в текущей сессии PostgreSQL."""

    db: Session
    event_id: str

    def _rows(self) -> Select[tuple[MasterDecision]]:
        return select(MasterDecision).where(MasterDecision.event_id == self.event_id)

    def current_revision(self) -> int:
        """Ревизия под блокировкой для записи или в снимке чтения. До первого решения версия равна нулю."""
        query = self._rows().with_only_columns(func.coalesce(func.max(MasterDecision.revision), 0))
        return self.db.execute(query).scalar_one()

    def by_request(self, author_id: str, key: str) -> MasterDecision | None:
        """Возвращает исходную ревизию команды автора, даже если позднее её исправили."""
        return self.db.scalar(
            self._rows().where(MasterDecision.author_user_id == author_id, MasterDecision.idempotency_key == key)
        )

    def category_before(self, revision: int) -> str:
        """До первого решения минуты на проверке. При повторе читаем предшественника именно принятой версии."""
        if revision == 1:
            return "pending"
        query = self._rows().with_only_columns(MasterDecision.category).where(MasterDecision.revision == revision - 1)
        return self.db.execute(query).scalar_one()

    def history(self) -> Sequence[MasterDecision]:
        """Все ревизии остановки от первого решения до действующего."""
        return self.db.scalars(self._rows().order_by(MasterDecision.revision)).all()

    def append(
        self,
        *,
        revision: int,
        category: str,
        comment: str | None,
        based_on_assessment_id: str | None,
        evidence_hash: str | None,
        author_user_id: str,
        idempotency_key: str | None,
    ) -> MasterDecision:
        """Добавляет новую ревизию решения со ссылкой на основания."""
        row = MasterDecision(
            event_id=self.event_id,
            revision=revision,
            category=category,
            comment=comment,
            based_on_assessment_id=based_on_assessment_id,
            evidence_hash=evidence_hash,
            author_user_id=author_user_id,
            idempotency_key=idempotency_key,
        )
        self.db.add(row)
        return row
