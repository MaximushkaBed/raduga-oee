"""Выборка свидетельств в полуоткрытых интервалах уже доступных смен и остановок."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Self

from sqlalchemy import ColumnCollection, ColumnElement, Result, Select, Subquery, and_, func, literal, or_, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session, aliased

from app.db.models.accounts import User
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, StopEvent
from app.db.types import UTCDateTime


def _message_in_window(window: ColumnCollection) -> ColumnElement[bool]:
    return and_(
        ControllerMessage.shift_id == window.shift_id,
        ControllerMessage.time >= window.start,
        ControllerMessage.time < window.end,
    )


def _current_note_in_window(window: ColumnCollection) -> ColumnElement[bool]:
    # Новая версия заметки вне окна тоже исключает прежнюю из свидетельств.
    newer = aliased(MasterNote)
    superseded = (
        select(newer.id)
        .where(
            newer.shift_id == MasterNote.shift_id,
            newer.record_id == MasterNote.record_id,
            newer.revision > MasterNote.revision,
        )
        .correlate(MasterNote)
        .exists()
    )
    return and_(
        MasterNote.shift_id == window.shift_id,
        MasterNote.start < window.end,
        MasterNote.end > window.start,
        ~superseded,
    )


def stop_has_evidence() -> ColumnElement[bool]:
    """Проверяет наличие тех же свидетельств, которые войдут в снимок оценки остановки."""
    window = StopEvent.__table__.c
    return or_(
        select(ControllerMessage.id).where(_message_in_window(window)).correlate(StopEvent).exists(),
        select(MasterNote.id).where(_current_note_in_window(window)).correlate(StopEvent).exists(),
    )


@dataclass(frozen=True, slots=True)
class EvidenceWindows:
    """Сообщения и заметки для одних и тех же окон в транзакции вызывающего кода."""

    db: Session
    windows: Subquery

    @classmethod
    def for_events(cls, db: Session, event_ids: Collection[str]) -> Self:
        """Границы выбранных остановок берутся из того же снимка PostgreSQL."""
        query = select(StopEvent.id, StopEvent.shift_id, StopEvent.start, StopEvent.end).where(
            StopEvent.id.in_(event_ids)
        )
        return cls(db, query.subquery())

    @classmethod
    def for_interval(cls, db: Session, shift_id: str, start: datetime, end: datetime) -> Self:
        """Одиночное окно используется также для эпизодов замедления, у которых нет ID остановки."""
        query = select(
            literal(shift_id).label("id"),
            literal(shift_id).label("shift_id"),
            literal(start, UTCDateTime()).label("start"),
            literal(end, UTCDateTime()).label("end"),
        )
        return cls(db, query.subquery())

    @classmethod
    def interval_record_ids(
        cls, db: Session, shift_id: str, intervals: Sequence[tuple[datetime, datetime]]
    ) -> list[list[str]]:
        """Ссылки по интервалам смены в исходном порядке. Окно без свидетельств получает пустой список."""
        ids: list[list[str]] = [[] for _ in intervals]
        if not intervals:
            return ids
        # Два массива обходят лимит параметров PostgreSQL на длинной смене. Номер окна начинается с единицы.
        times = ARRAY(UTCDateTime())
        bounds = (
            func.unnest(
                literal([start for start, _ in intervals], times), literal([end for _, end in intervals], times)
            )
            .table_valued("start", "end", with_ordinality="id")
            .render_derived()
        )
        windows = select(bounds.c.id, literal(shift_id).label("shift_id"), bounds.c.start, bounds.c.end).subquery()
        evidence = cls(db, windows)
        for query in (
            evidence._message_query().with_only_columns(windows.c.id, ControllerMessage.record_id),
            evidence._note_query().with_only_columns(windows.c.id, MasterNote.record_id),
        ):
            for position, record_id in db.execute(query):
                ids[position - 1].append(record_id)
        return ids

    def messages(self) -> Result[tuple[str, ControllerMessage]]:
        """Сообщения упорядочены внутри каждого окна так же, как во входе модели."""
        return self.db.execute(self._message_query())

    def _message_query(self) -> Select:
        window = self.windows.c
        return (
            select(window.id, ControllerMessage)
            .select_from(self.windows)
            .join(ControllerMessage, _message_in_window(window))
            .order_by(window.id, ControllerMessage.time, ControllerMessage.record_id)
        )

    def notes(self) -> Result[tuple[str, MasterNote, str | None]]:
        """В карточке заметки имя автора доступно и после изменения его роли."""
        query = self._note_query().add_columns(User.display_name).outerjoin(User, User.id == MasterNote.author_user_id)
        return self.db.execute(query)

    def _note_query(self) -> Select:
        window = self.windows.c
        return (
            select(window.id, MasterNote)
            .select_from(self.windows)
            .join(MasterNote, _current_note_in_window(window))
            .order_by(window.id, MasterNote.start, MasterNote.record_id)
        )
