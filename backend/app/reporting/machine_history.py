"""История станка (экран «Станок»): все смены станка в источнике, наложенные друг на друга.

Здесь только выборка и права: станок вне области и чужой станок дают одинаковый 404 (ADR-0007).
Расчёты — app.shifts.history (наложение, часы смены, находки, профиль цикла) и app.shifts.metrics.
"""

from __future__ import annotations

import logging
from collections import Counter, defaultdict

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso, local_date
from app.db.crud import equipment as equipment_crud
from app.db.crud import repairs as repair_crud
from app.db.crud import shifts as shifts_crud
from app.db.models.equipment import Machine
from app.db.models.sources import DataSource
from app.investigations.repairs import order_views
from app.investigations.review import ShiftReview
from app.observability import log_event
from app.reporting.schemas import StopCauseTotal
from app.shifts import history, metrics
from app.shifts.queries import shift_input

log = logging.getLogger(__name__)
DEFAULT_HOURS = 8


def visible_machine(db: Session, ctx: OrgContext, machine_external_id: str) -> Machine:
    """Для истории и пояснения чужой и отсутствующий станки дают одинаковый ответ."""
    machine = equipment_crud.machine_by_external_id(db, ctx.org.id, machine_external_id)
    if machine is None or not ctx.can("production.read", machine_external_id):
        raise not_found("Станок не найден.")
    return machine


def machine_history(db: Session, ctx: OrgContext, source: DataSource, machine_external_id: str) -> dict:
    """Смены станка по порядку с лентами от начала смены, разбивка по часам, находки и профиль цикла."""
    machine = visible_machine(db, ctx, machine_external_id)
    # смены всех доступных станков источника: из них же — список станков для переключателя на экране
    visible = shifts_crud.visible_shifts(db, ctx.org.id, source.id, ctx.machines_with("production.read"))
    shifts = [s for s in visible if s.machine_id == machine.id]
    inputs = [shift_input(db, s) for s in shifts]
    hours = max((history.hours_in_shift(i) for i in inputs), default=DEFAULT_HOURS)
    bins = hours * 60 // history.CYCLE_BIN_MIN
    timelines = [history.timeline_offsets(i) for i in inputs]
    per_shift_cycles = [history.cycle_bins(i, bins) for i in inputs]

    reviews = ShiftReview.for_shifts(db, [shift.id for shift in shifts])
    causes: defaultdict[str, StopCauseTotal] = defaultdict(StopCauseTotal)
    rows = []
    for shift, inp, timeline, cycles in zip(shifts, inputs, timelines, per_shift_cycles, strict=True):
        confirmed = reviews[shift.id].confirmed_categories()
        if confirmed:
            seconds = metrics.downtime_by_category_seconds(inp, confirmed)
            for category, count in Counter(confirmed.values()).items():
                total = causes[category]
                total.event_count += count
                total.planned_stop_seconds += seconds[category]
                total.shift_ids.append(shift.id)
        calc = metrics.compute(inp)
        rows.append(
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "date": local_date(shift.start),
                "product": shift.product,
                "start": iso(shift.start),
                "end": iso(shift.end),
                "complete": calc["complete"],
                "open": calc["open"],
                "incomplete_reasons": calc["incomplete_reasons"],
                "good": calc["good"],
                "target_good": shift.target_good,
                "fulfillment": calc["fulfillment"],
                "oee": calc["oee"],
                "stop_seconds": calc["stop_seconds"],
                "no_signal_seconds": calc["no_signal_seconds"],
                "ideal_cycle_s": inp.ideal_cycle_s,
                "timeline": timeline,
                "cycle_bins": cycles,
            }
        )

    machines = sorted({s.machine.external_id for s in visible})
    log_event(log, logging.INFO, "analytics.machine_history", source_id=source.id, shifts=len(rows))
    return {
        "machine": machine.external_id,
        "source": source.slug,
        "machines": machines,
        "hours": hours,
        "cycle_bin_minutes": history.CYCLE_BIN_MIN,
        "repairs": order_views(repair_crud.shift_steps(db, reviews.keys())),
        "stop_causes": {
            "by_category": dict(causes),
            "pending_events": sum(review.pending_count for review in reviews.values()),
        },
        "shifts": rows,
        "by_hour": history.by_hour(timelines, hours),
        "findings": history.findings(timelines, hours, [shift.id for shift in shifts]),
        "cycle_profile": history.cycle_profile(per_shift_cycles),
    }
