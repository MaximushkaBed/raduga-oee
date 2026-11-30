"""Сводка руководителя за день по разрешённым станкам (экран 16).

Суммируются только сопоставимые величины: детали разных изделий не складываются, OEE не усредняется.
Арифметика показателей — в app.shifts.metrics.
"""

from __future__ import annotations

from collections import Counter

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.timezone import iso, local_date
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.db.types import utcnow
from app.investigations.decision_queries import latest_decisions, needs_review
from app.shifts import metrics
from app.shifts.queries import shift_input

SECONDS_PER_MINUTE = 60


def overview_summary(db: Session, ctx: OrgContext, source: DataSource, day: str | None) -> dict:
    """Сводка разрешённых станков за день (ГГГГ-ММ-ДД в поясе отображения; None — последний день с данными).

    Детали разных изделий не суммируются, OEE не усредняется: общие числа — только сопоставимые
    (количество станков и смен, смены ниже задания по полным данным, суммарные машинные секунды простоя).
    Неполные смены показываются отдельно и не считаются «ниже задания» — неизвестное не выдаётся за плохое.
    Дата без смен — 404 no_shifts_for_date со списком доступных дат.
    """
    allowed = ctx.machines_with("production.read")
    all_shifts = [
        shift
        for shift in db.scalars(
            select(Shift).where(Shift.organization_id == ctx.org.id, Shift.source_id == source.id).order_by(Shift.start)
        )
        if shift.machine.external_id in allowed
    ]
    dates = sorted({local_date(shift.start) for shift in all_shifts})
    if day is None:
        day = dates[-1] if dates else None
    elif day not in dates and dates:
        raise HTTPException(
            404,
            {"code": "no_shifts_for_date", "message": "За эту дату нет доступных смен.", "details": {"dates": dates}},
        )
    shifts = [shift for shift in all_shifts if local_date(shift.start) == day]

    # Остановки и действующие решения всех смен дня — одним запросом, а не по запросу на смену.
    stops_by_shift: Counter[str] = Counter()
    pending_by_shift: Counter[str] = Counter()
    for stop, decision in latest_decisions(db, [shift.id for shift in shifts]):
        stops_by_shift[stop.shift_id] += 1
        if needs_review(db, stop, decision):
            pending_by_shift[stop.shift_id] += 1

    rows = []
    for shift in shifts:
        inp = shift_input(db, shift)
        calc = metrics.compute(inp)
        episodes = metrics.slowdown_episodes(inp)
        rows.append(
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "machine": shift.machine.external_id,
                "product": shift.product,
                "complete": calc["complete"],
                "open": calc["open"],
                "incomplete_reasons": calc["incomplete_reasons"],
                "good": calc["good"],
                "target_good": shift.target_good,
                "fulfillment": calc["fulfillment"],
                "shortfall": calc["shortfall"],
                "oee": calc["oee"],
                "stop_seconds": calc["stop_seconds"],
                "no_signal_seconds": calc["no_signal_seconds"],
                "stops": stops_by_shift[shift.id],
                "pending_events": pending_by_shift[shift.id],
                "slowdown_episodes": len(episodes),
                "slowdown_units": calc["losses"]["slowdown_units"] if calc["losses"] else None,
                # мини-график хода смены на схеме участка: границы смены и лента состояний без циклов
                "start": iso(shift.start),
                "end": iso(shift.end),
                "timeline": [
                    {"state": t["state"], "start": iso(t["start"]), "end": iso(t["end"])}
                    for t in metrics.state_timeline(inp)
                ],
            }
        )
    rows.sort(key=lambda r: (r["machine"], r["shift"]))

    below = [r for r in rows if r["complete"] and r["shortfall"] and r["shortfall"] > 0]
    incomplete = [r for r in rows if not r["complete"]]
    attention = []
    # Из смен ниже задания в «Требует внимания» выносится одна — с наименьшим выполнением.
    worst = min(below, key=lambda r: r["fulfillment"], default=None)
    if worst:
        parts = []
        if worst["stops"]:
            parts.append("остановки")
        if worst["slowdown_episodes"]:
            parts.append("замедления")
        attention.append(
            {
                "kind": "below_target",
                "machine": worst["machine"],
                "shift": worst["shift"],
                "shift_id": worst["shift_id"],
                "title": f"{worst['machine']}: ниже выполнение задания",
                "text": f"Проверьте {' и '.join(parts)}." if parts else "Проверьте смену.",
            }
        )
    for r in incomplete:
        if "missing_shift_end" in r["incomplete_reasons"]:
            text = "Станок передал данные до конца плановой смены. Ожидается подтверждение её закрытия."
        elif r["open"]:
            text = "Смена ещё идёт: итог появится после закрытия."
        elif r["no_signal_seconds"]:
            no_signal_min = round(r["no_signal_seconds"] / SECONDS_PER_MINUTE)
            text = f"Нет связи {no_signal_min} мин — итоговый OEE и выполнение задания неизвестны."
        elif "state_data_missing" in r["incomplete_reasons"]:
            text = "За часть планового времени отсутствуют записи состояния станка."
        elif "planned_time_mismatch" in r["incomplete_reasons"]:
            text = "Плановое время смены расходится с расписанием перерывов."
        else:
            text = "Сводка качества неполная — итоговые показатели неизвестны."
        attention.append(
            {
                "kind": "incomplete",
                "machine": r["machine"],
                "shift": r["shift"],
                "shift_id": r["shift_id"],
                "title": f"{r['machine']}: неполные данные",
                "text": text,
            }
        )

    pending_total = sum(r["pending_events"] for r in rows)
    first_pending = next((r["shift_id"] for r in rows if r["pending_events"]), None)
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "date": day,
            "dates": dates,
            "view": "machines",
        },
        "as_of": iso(utcnow()),
        "totals": {
            "machines": len({r["machine"] for r in rows}),
            "shifts": len(rows),
            "below_target": len(below),
            "incomplete": len(incomplete),
            # машинные секунды простоя складываются корректно; детали разных изделий — нет
            "downtime_machine_seconds": sum(r["stop_seconds"] for r in rows),
            "products": sorted({r["product"] for r in rows}),
        },
        "machines": rows,
        "attention": attention,
        "pending_events": {
            "count": pending_total,
            "first_shift_id": first_pending,
            "filters": {"source": source.slug, "date": day, "status": "pending"} if day else None,
        },
        "all_shifts": [
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "machine": shift.machine.external_id,
                "date": local_date(shift.start),
                "product": shift.product,
            }
            for shift in all_shifts
        ],
        "permissions": {"decide": ctx.can_any("decisions.confirm")},
    }
