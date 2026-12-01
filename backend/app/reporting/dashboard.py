"""Дашборд вкладки «Аналитика»: один ответ на вопросы «что не так, почему, когда и на каком станке».

Здесь только выборка, права и сборка ответа; расчёты — app.shifts.analytics, app.shifts.history и
app.shifts.metrics. Станок вне области и чужой станок дают одинаковый 404 (ADR-0007), как история станка.
Категории причин совпадают с историей станка: подтверждённые решения мастера (ShiftReview), поэтому
минуты «Поломки» на дашборде и на экране станка одни и те же. Неразобранные остановки дополнительно
показывают предложение ИИ — отдельной строкой с origin="ai", не смешиваясь с решениями.
"""

from __future__ import annotations

import logging

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.timezone import iso, local_date
from app.db.crud import assessments as assessments_crud
from app.db.crud import shifts as shifts_crud
from app.db.models.sources import DataSource
from app.investigations.policy import CATEGORY_TITLES
from app.investigations.review import ShiftReview
from app.observability import log_event
from app.reporting.machine_history import DEFAULT_HOURS, visible_machine
from app.shifts import analytics, history, metrics
from app.shifts.queries import shift_summary_inputs

log = logging.getLogger(__name__)
# Предложение ИИ входит в Pareto только с выводом «предложено» и категорией; «недостаточно данных» —
# это «не разобрано», а не причина.
AI_ACCEPTED_STATUS = "proposed"
TITLES = {**CATEGORY_TITLES, analytics.UNREVIEWED: "Не разобрано"}


def _causes(review: ShiftReview, ai: dict[str, str]) -> dict[str, tuple[str, str]]:
    """Запись STOP → (категория, origin): решение мастера, иначе предложение ИИ."""
    out = {key: (category, "master") for key, category in review.confirmed_categories().items()}
    for key, event_id in review.unconfirmed_events().items():
        if event_id in ai:
            out[key] = (ai[event_id], "ai")
    return out


def _titled(items: list[dict]) -> list[dict]:
    return [{**i, "title": TITLES.get(i["category"], i["category"])} for i in items]


def analytics_dashboard(
    db: Session,
    ctx: OrgContext,
    source: DataSource,
    machine_external_id: str | None,
    *,
    include_unreviewed: bool = False,
) -> dict:
    """Итоги, Pareto причин, остановки по часам смены, тренд по сменам и карточки станков источника."""
    visible = shifts_crud.visible_shifts(db, ctx.org.id, source.id, ctx.machines_with("production.read"))
    machines = sorted({s.machine.external_id for s in visible})
    shifts = visible
    if machine_external_id is not None:
        machine = visible_machine(db, ctx, machine_external_id)
        shifts = [s for s in visible if s.machine_id == machine.id]

    # циклы для дашборда не нужны: количества задаёт сводка ОТК, время — состояния
    inputs = [inp for _, inp in shift_summary_inputs(db, source, shifts)]
    calcs = [metrics.compute(i) for i in inputs]
    reviews = ShiftReview.for_shifts(db, [s.id for s in shifts])
    unconfirmed = {event_id for r in reviews.values() for event_id in r.unconfirmed_events().values()}
    ai = {
        event_id: a.category
        for event_id, a in assessments_crud.latest_assessments(db, unconfirmed).items()
        if a.status == AI_ACCEPTED_STATUS and a.category in CATEGORY_TITLES
    }
    parts = [analytics.stop_parts(i, _causes(reviews[s.id], ai)) for s, i in zip(shifts, inputs, strict=True)]

    unreviewed_stops = None
    if include_unreviewed:
        unreviewed_stops = []
        for shift, inp, shift_parts in zip(shifts, inputs, parts, strict=True):
            events = reviews[shift.id].unconfirmed_events()
            states = {st.record_id: st for st in inp.states}
            can_open = ctx.can("evidence.read", shift.machine.external_id)
            for part in shift_parts:
                if part["origin"] != analytics.UNREVIEWED:
                    continue
                state = states[part["record_id"]]
                unreviewed_stops.append(
                    {
                        "shift_id": shift.id,
                        "shift": shift.external_id,
                        "machine": shift.machine.external_id,
                        "start": iso(state.start),
                        "end": iso(state.end),
                        "planned_seconds": part["seconds"],
                        "event_id": events.get(state.record_id) if can_open else None,
                    }
                )

    hours = max((history.hours_in_shift(i) for i in inputs), default=DEFAULT_HOURS)
    timelines = [history.timeline_offsets(i) for i in inputs]
    shift_ids = [s.id for s in shifts]
    labels = [s.machine.external_id for s in shifts]

    rows = []
    for s, c, inp, timeline in zip(shifts, calcs, inputs, timelines, strict=True):
        rows.append(
            {
                "shift_id": s.id,
                "shift": s.external_id,
                "machine": s.machine.external_id,
                "date": local_date(s.start),
                "complete": c["complete"],
                "open": c["open"],
                "incomplete_reasons": c["incomplete_reasons"],
                "oee": c["oee"],
                "fulfillment": c["fulfillment"],
                "stop_seconds": c["stop_seconds"],
                "no_signal_seconds": c["no_signal_seconds"],
                # строка тепловой карты: плановые секунды простоя по часам смены (перерывы вычтены, как в
                # простое и Pareto); «без связи» отдельно — это не простой
                "stop_by_hour": analytics.stop_seconds_by_hour(inp, hours),
                "no_signal_by_hour": history.seconds_by_hour(timeline, hours, "NO_SIGNAL"),
            }
        )

    cards = []
    for name, idx in analytics.group_by_machine(labels).items():
        m_calcs = [calcs[i] for i in idx]
        m_parts = [(shift_ids[i], parts[i]) for i in idx]
        cards.append(
            {
                "machine": name,
                **analytics.totals(m_calcs, [parts[i] for i in idx]),
                "top_causes": _titled(analytics.top_causes(m_parts)),
                # закономерность по часам смены только внутри станка: у разных станков свои режимы
                "findings": history.findings([timelines[i] for i in idx], hours, [shift_ids[i] for i in idx]),
            }
        )

    log_event(log, logging.INFO, "analytics.dashboard", source_id=source.id, shifts=len(rows))
    board = analytics.pareto(list(zip(shift_ids, parts, strict=True)))
    return {
        "source": source.slug,
        "machine": machine_external_id,
        "machines": machines,
        "hours": hours,
        "totals": analytics.totals(calcs, parts),
        "unreviewed_stops": unreviewed_stops,
        "pareto": {"total_seconds": board["total_seconds"], "items": _titled(board["items"])},
        "shifts": rows,
        "machine_cards": cards,
    }
