"""Выборка свидетельств в полуоткрытых интервалах уже доступных смен и остановок."""

from collections.abc import Collection
from dataclasses import dataclass
from datetime import datetime
from typing import Self

from sqlalchemy import Result, Subquery, and_, literal, select
from sqlalchemy.orm import Session, aliased

from app.db.models.accounts import User
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, StopEvent
from app.db.types import UTCDateTime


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

    def messages(self) -> Result[tuple[str, ControllerMessage]]:
        """Сообщения упорядочены внутри каждого окна так же, как во входе модели."""
        window = self.windows.c
        return self.db.execute(
            select(window.id, ControllerMessage)
            .select_from(self.windows)
            .join(
                ControllerMessage,
                and_(
                    ControllerMessage.shift_id == window.shift_id,
                    ControllerMessage.time >= window.start,
                    ControllerMessage.time < window.end,
                ),
            )
            .order_by(window.id, ControllerMessage.time, ControllerMessage.record_id)
        )

    def notes(self) -> Result[tuple[str, MasterNote, str | None]]:
        """Только действующие ревизии. Новая версия вне окна тоже исключает прежнюю из результата."""
        window = self.windows.c
        newer = aliased(MasterNote)
        superseded = (
            select(newer.id)
            .where(
                newer.shift_id == MasterNote.shift_id,
                newer.record_id == MasterNote.record_id,
                newer.revision > MasterNote.revision,
            )
            .exists()
        )
        return self.db.execute(
            select(window.id, MasterNote, User.display_name)
            .select_from(self.windows)
            .join(
                MasterNote,
                and_(
                    MasterNote.shift_id == window.shift_id, MasterNote.start < window.end, MasterNote.end > window.start
                ),
            )
            .outerjoin(User, User.id == MasterNote.author_user_id)
            .where(~superseded)
            .order_by(window.id, MasterNote.start, MasterNote.record_id)
        )
