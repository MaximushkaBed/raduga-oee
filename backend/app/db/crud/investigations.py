"""Остановки и заметки мастера в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence
from datetime import date, datetime

from sqlalchemy import Date, Select, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import Shift, StopEvent


def lock_scoped_stop(db: Session, event_id: str, org_id: str) -> str | None:
    """Блокирует остановку в организации до конца транзакции решения мастера или предложения сотрудника."""
    return db.scalar(
        select(StopEvent.id).where(StopEvent.id == event_id, StopEvent.organization_id == org_id).with_for_update()
    )


def get_master_note(db: Session, identifier: str) -> MasterNote | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(MasterNote, identifier)


def latest_note(db: Session, shift_id: str, record_id: str) -> MasterNote | None:
    """Последняя версия заметки по исходному идентификатору в этой смене."""
    return db.scalar(
        select(MasterNote)
        .where(MasterNote.shift_id == shift_id, MasterNote.record_id == record_id)
        .order_by(MasterNote.revision.desc())
        .limit(1)
    )


def queue_query(
    org_id: str, source_id: str, allowed: set[str], shift_id: str | None, day: date | None, timezone: str
) -> Select[tuple[StopEvent]]:
    """Общая область очереди остановок и счётчика её изменений по производственной дате."""
    query = (
        select(StopEvent)
        .join(StopEvent.shift)
        .join(Shift.machine)
        .where(StopEvent.organization_id == org_id, StopEvent.source_id == source_id, Machine.external_id.in_(allowed))
    )
    if day is not None:
        # Ночная смена целиком относится к дню её начала, как в сводке руководителя.
        shift_day = func.timezone(timezone, Shift.start).cast(Date)
        query = query.where(shift_day == day)
    if shift_id:
        query = query.where(StopEvent.shift_id == shift_id)
    return query


def queue_stops(db: Session, query: Select[tuple[StopEvent]]) -> Sequence[StopEvent]:
    """Доступные остановки из общей области очереди в хронологическом порядке."""
    return db.scalars(query.order_by(StopEvent.start)).all()


def create_master_note(
    db: Session,
    *,
    shift_id: str,
    record_id: str,
    revision: int = 1,
    start: datetime,
    end: datetime,
    comment: str,
    origin: str,
    author_user_id: str | None = None,
) -> MasterNote:
    """Записывает новую версию заметки с происхождением и авторством."""
    row = MasterNote(
        shift_id=shift_id,
        record_id=record_id,
        revision=revision,
        start=start,
        end=end,
        comment=comment,
        origin=origin,
        author_user_id=author_user_id,
    )
    db.add(row)
    return row


def append_user_note_revision(
    db: Session, previous: MasterNote, author_id: str, start: datetime, end: datetime, comment: str
) -> MasterNote | None:
    """Добавляет ровно следующую ревизию. None означает, что эта версия уже сохранена другим запросом."""
    statement = insert(MasterNote).values(
        shift_id=previous.shift_id,
        record_id=previous.record_id,
        revision=previous.revision + 1,
        start=start,
        end=end,
        comment=comment,
        origin="user",
        author_user_id=author_id,
    )
    return db.scalar(
        statement.on_conflict_do_nothing(
            index_elements=[MasterNote.shift_id, MasterNote.record_id, MasterNote.revision]
        ).returning(MasterNote)
    )
