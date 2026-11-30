"""Чтение действующих решений для сводки, списка смен и ответа мастеру.

Остановки и последние ревизии выбранных смен загружаются одним запросом.
Для решений с отпечатком свидетельств отдельно проверяются актуальные сообщения и заметки.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.crud.decisions import latest_decisions as latest_decisions
from app.db.crud.proposals import EventProposals
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import StopEvent
from app.investigations.evidence import evidence_for, records_hash
from app.investigations.policy import CATEGORY_TITLES
from app.shifts import metrics
from app.shifts.queries import shift_input


def needs_review(db: Session, event: StopEvent, decision: MasterDecision | None) -> bool:
    """Новые свидетельства или действующее предложение после текущего вердикта возвращают остановку мастеру."""
    if decision is None:
        return True
    has_late = EventProposals(db, event.id).has_active_at_revision(decision.revision)
    records = evidence_for(db, event) if decision.evidence_hash is not None and not has_late else []
    return decision_changed(decision, has_late, records)


def decision_changed(decision: MasterDecision, has_late_proposal: bool, records: list[dict]) -> bool:
    """Прежнее решение без отпечатка возвращается мастеру только при новом предложении."""
    return has_late_proposal or (decision.evidence_hash is not None and decision.evidence_hash != records_hash(records))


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
