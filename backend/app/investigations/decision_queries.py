"""Чтение действующих решений для сводки, списка смен и ответа мастеру.

Остановки и последние ревизии выбранных смен загружаются одним запросом.
Для решений с отпечатком свидетельств отдельно проверяются актуальные сообщения и заметки.
"""

from __future__ import annotations

from collections.abc import Collection

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.models.investigations import HumanProposal, MasterDecision
from app.db.models.shifts import StopEvent
from app.investigations.evidence import evidence_hash
from app.investigations.policy import CATEGORY_TITLES
from app.shifts import metrics
from app.shifts.queries import shift_input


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
    """Новые свидетельства или действующее предложение после текущего вердикта возвращают остановку мастеру."""
    if decision is None:
        return True
    late_proposal = select(HumanProposal.id).where(
        HumanProposal.event_id == event.id,
        HumanProposal.decision_revision == decision.revision,
        HumanProposal.withdrawn_at.is_(None),
    )
    return bool(db.scalar(select(late_proposal.exists()))) or (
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


def decision_dict(d: MasterDecision | None) -> dict | None:
    """Версия решения мастера для ответа API; based_on_assessment_id — сохранённая ссылка на оценку этой остановки."""
    if d is None:
        return None
    return {
        "id": d.id,
        "revision": d.revision,
        "category": d.category,
        "category_title": CATEGORY_TITLES[d.category],
        "comment": d.comment,
        "author": d.author.display_name,
        "created_at": iso(d.created_at),
        "based_on_assessment_id": d.based_on_assessment_id,
    }


def decision_response(db: Session, event: StopEvent, applied_revision: int, *, replayed: bool) -> dict:
    """Ревизия команды неизменна. Категории и счётчик пересмотра учитывают действующие решения смены."""
    shift = event.shift
    inp = shift_input(db, shift, with_cycles=False)
    calc = metrics.compute(inp)
    categories = {}
    pending = 0
    current = None
    for stop, decision in latest_decisions(db, [shift.id]):
        if stop.id == event.id:
            current = decision
        if decision:
            categories[stop.state_record_id] = decision.category
        if needs_review(db, stop, decision):
            pending += 1
    return {
        "decision": decision_dict(current),
        "applied_revision": applied_revision,
        "replayed": replayed,
        "pending_count": pending,
        "downtime_by_category_seconds": metrics.downtime_by_category_seconds(inp, categories),
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }
