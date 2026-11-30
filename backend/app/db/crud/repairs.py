"""Переходы ремонта по остановке, видимым сменам и области очереди."""

from collections.abc import Collection

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.db.models.investigations import RepairStep
from app.db.models.shifts import StopEvent


def event_steps(db: Session, event_id: str) -> list[RepairStep]:
    """Возвращает версии поручений в порядке переходов."""
    return list(
        db.scalars(
            select(RepairStep)
            .where(RepairStep.event_id == event_id)
            .order_by(RepairStep.decision_revision, RepairStep.version)
        )
    )


def shift_steps(db: Session, shift_ids: Collection[str]) -> list[RepairStep]:
    """Читает историю сразу для всех смен выбранного станка вместе с авторами."""
    return list(
        db.scalars(
            select(RepairStep)
            .join(StopEvent, StopEvent.id == RepairStep.event_id)
            .where(StopEvent.shift_id.in_(shift_ids))
            .order_by(RepairStep.event_id, RepairStep.decision_revision, RepairStep.version)
        )
    )


def open_events(events: Select[tuple[StopEvent]]) -> Select[tuple[StopEvent]]:
    """Оставляет остановки с поручением хотя бы одной ревизии, ожидающим принятия или закрытия."""
    open_orders = (
        select(RepairStep.event_id)
        .group_by(RepairStep.event_id, RepairStep.decision_revision)
        .having(func.max(RepairStep.version) < 3)
    )
    return events.where(StopEvent.id.in_(open_orders))


def change_count(db: Session, events: Select[tuple[StopEvent]]) -> int:
    """Каждый неизменяемый переход увеличивает версию видимой очереди."""
    return db.scalar(
        select(func.count())
        .select_from(RepairStep)
        .where(RepairStep.event_id.in_(events.with_only_columns(StopEvent.id)))
    )


def append_step(db: Session, step: RepairStep) -> None:
    """Сохраняет переход в открытой транзакции после блокировки остановки."""
    db.add(step)
    db.flush()


def event_change_count(db: Session, event_id: str) -> int:
    """Версия SSE-карточки охватывает все поручения одной остановки."""
    return db.scalar(select(func.count()).select_from(RepairStep).where(RepairStep.event_id == event_id))
