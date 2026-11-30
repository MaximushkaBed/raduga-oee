"""Чтение действующих решений для сводки, списка смен и ответа мастеру.

Остановки и последние ревизии выбранных смен загружаются одним запросом.
Для решений с отпечатком свидетельств отдельно проверяются актуальные сообщения и заметки.
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from app.core.timezone import iso
from app.db.crud.decisions import EventDecisions
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import StopEvent
from app.investigations.policy import CATEGORY_TITLES
from app.investigations.review import ShiftReview
from app.shifts import metrics
from app.shifts.queries import shift_input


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


def decision_response(db: Session, event: StopEvent, applied: MasterDecision, *, replayed: bool) -> dict:
    """Ревизия команды неизменна. Категории и счётчик пересмотра учитывают действующие решения смены."""
    shift = event.shift
    inp = shift_input(db, shift, with_cycles=False)
    calc = metrics.compute(inp)
    review = ShiftReview.for_shift(db, shift.id)
    return {
        "decision": decision_dict(review.decision_for(event.state_record_id)),
        "applied_revision": applied.revision,
        "allocation": {
            "from_category": EventDecisions(db, event.id).category_before(applied.revision),
            "to_category": applied.category,
            "seconds": metrics.planned_stop_seconds(
                metrics.Interval(event.start, event.end), metrics.Interval(inp.start, inp.horizon), inp.breaks
            ),
        },
        "replayed": replayed,
        "pending_count": review.pending_count,
        "downtime_by_category_seconds": metrics.downtime_by_category_seconds(inp, review.categories()),
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }
