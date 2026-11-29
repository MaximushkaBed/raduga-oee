"""Чтение действующих решений для сводки, списка смен и ответа мастеру.

Остановки и последние ревизии выбранных смен загружаются одним запросом.
Для решений с отпечатком свидетельств отдельно проверяются актуальные сообщения и заметки.
"""

from __future__ import annotations

from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models.investigations import MasterDecision, StopEvent
from app.investigations.evidence import evidence_hash


def latest_decisions(db: Session, shift_ids: Collection[str]) -> list[tuple[StopEvent, MasterDecision | None]]:
    """Все остановки указанных смен с действующим решением (наибольший revision) или None, если решения нет.

    Один SELECT к stop_events и master_decisions на весь набор, порядок — по смене и началу остановки.
    Пустой набор смен не обращается к БД.
    """
    if not shift_ids:
        return []
    latest_id = (
        select(MasterDecision.id)
        .where(MasterDecision.event_id == StopEvent.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )
    rows = db.execute(
        select(StopEvent, MasterDecision)
        .outerjoin(MasterDecision, MasterDecision.id == latest_id)
        .where(StopEvent.shift_id.in_(list(shift_ids)))
        .order_by(StopEvent.shift_id, StopEvent.start)
    )
    return [(stop, decision) for stop, decision in rows]


def needs_review(db: Session, event: StopEvent, decision: MasterDecision | None) -> bool:
    """Остановка ждёт мастера: решения нет или после решения изменились свидетельства.

    Решения, сохранённые до появления evidence_hash (поле NULL), считаются окончательными:
    сравнивать их не с чем, и возвращать их на пересмотр было бы ложной тревогой.
    """
    return decision is None or (
        decision.evidence_hash is not None and decision.evidence_hash != evidence_hash(db, event)
    )


def current_decision(db: Session, event: StopEvent) -> MasterDecision | None:
    """Действующее решение мастера — версия с наибольшим revision; None — решения нет."""
    return db.scalar(
        select(MasterDecision)
        .where(MasterDecision.event_id == event.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
    )


def pending_count(db: Session, shift_id: str) -> int:
    """Количество остановок одной смены, по которым мастер ещё должен принять решение."""
    return sum(needs_review(db, stop, decision) for stop, decision in latest_decisions(db, [shift_id]))
