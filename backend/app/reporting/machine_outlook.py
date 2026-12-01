"""Прогноз работы станка: сколько годных ожидать в следующую смену — по фактическим сменам станка.

Вкладка «Прогноз» отвечает на вопрос «что будет со станком», а не «что будет при выдуманных условиях»
(это сценарии). Модель та же, что в прогонах сценариев (app.forecasts.baseline, baseline-trend-v1):
линейный тренд годных по последним полным сменам, неполные смены в подбор не входят; диапазон — по
разбросу остатков (≈90%), не откалиброванная вероятность.

Чего в данных нет — плана следующей смены. Поэтому он задаётся явным допущением и отдаётся в ответе
(`next.assumed`): та же длительность и то же задание, что у последней смены станка, начало — через
обычный для станка интервал между сменами. Экран подписывает это допущение, а не выдаёт за расписание.
Здесь только выборка, права и сборка ответа; прогноз считает baseline.predict, итоги смен — metrics.compute.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from statistics import median

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.timezone import iso, local_date
from app.db.crud import shifts as shifts_crud
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.forecasts.baseline import MIN_HISTORY, MODEL_VERSION, ShiftPlan, predict
from app.forecasts.verification import PlanCheck
from app.observability import log_event
from app.reporting.machine_history import visible_machine
from app.shifts import metrics
from app.shifts.queries import shift_input

log = logging.getLogger(__name__)
# Станок с одной сменой — интервал до следующей неизвестен; берём сутки, как у учебного набора (смена в день).
DEFAULT_GAP = timedelta(days=1)


def comparable_setup(shift: Shift) -> tuple[str, float, int, int]:
    """Выпуск в штуках сопоставим при одинаковых изделии, нормативе, числе гнёзд и плановом времени."""
    return shift.product, shift.ideal_cycle_s, shift.active_cavities, shift.planned_seconds


def _next_plan(shifts: list) -> ShiftPlan:
    """Допущение о следующей смене: как последняя, через обычный для станка интервал между началами смен."""
    last = shifts[-1]
    gaps = [b.start - a.start for a, b in zip(shifts, shifts[1:], strict=False) if b.start > a.start]
    gap = median(gaps) if gaps else DEFAULT_GAP
    start = max(last.end, last.start + gap)
    return ShiftPlan(
        external_id="следующая", start=start, end=start + (last.end - last.start), target_good=last.target_good
    )


def _machine_outlook(name: str, product: str, shifts: list, calcs: list[dict]) -> dict:
    hist = [
        {
            "shift": s.external_id,
            "shift_id": s.id,
            "start": s.start,
            "end": s.end,
            "complete": c["complete"],
            "good": c["good"],
            "target_good": s.target_good,
            "incomplete_reasons": c["incomplete_reasons"],
        }
        for s, c in zip(shifts, calcs, strict=True)
        if not c["open"]  # идущая смена ещё не итог — в историю прогноза не входит
    ]
    closed = [s for s, c in zip(shifts, calcs, strict=True) if not c["open"]]
    rows = [
        {
            "shift": h["shift"],
            "shift_id": h["shift_id"],
            "date": local_date(h["start"]),
            "complete": h["complete"],
            "good": h["good"],
            "target_good": h["target_good"],
        }
        for h in hist
    ]
    if not closed:
        return {
            "machine": name,
            "product": product,
            "history": rows,
            "next": None,
            "forecast": None,
            "reason": "У станка ещё нет закрытых смен.",
        }
    plan = _next_plan(closed)
    setup = comparable_setup(closed[-1])
    comparable = [row for row, s in zip(hist, closed, strict=True) if comparable_setup(s) == setup]
    product = closed[-1].product
    forecast = predict(comparable, plan, closed[-1].end)
    nxt = {
        "date": local_date(plan.start),
        "start": iso(plan.start),
        "end": iso(plan.end),
        "target_good": plan.target_good,
        "assumed": True,
    }
    if forecast is None:
        return {
            "machine": name,
            "product": product,
            "history": rows,
            "next": nxt,
            "forecast": None,
            "reason": f"Для прогноза нужно не меньше {MIN_HISTORY} полных сопоставимых смен станка.",
        }
    target = plan.target_good
    return {
        "machine": name,
        "product": product,
        "history": rows,
        "next": nxt,
        "forecast": {
            "predicted_good": forecast["predicted_good"],
            "plan_delta_good": forecast["predicted_good"] - target if target > 0 else None,
            "shortfall_warning": PlanCheck(forecast["predicted_good"], target).warning,
            "range_low": forecast["range_low"],
            "range_high": forecast["range_high"],
            "n_observations": forecast["n_observations"],
            # ожидаемое выполнение задания: прогноз и границы диапазона к заданию следующей смены
            "fulfillment": forecast["predicted_good"] / target if target else None,
            "fulfillment_low": forecast["range_low"] / target if target else None,
            "fulfillment_high": forecast["range_high"] / target if target else None,
            "slope_per_shift": forecast["basis"]["slope_per_shift"],
            "inputs": forecast["basis"]["inputs"],
            "excluded_incomplete": forecast["basis"]["excluded_incomplete"],
            "model": MODEL_VERSION,
        },
        "reason": None,
    }


def machine_outlook(db: Session, ctx: OrgContext, source: DataSource, machine_external_id: str | None) -> dict:
    """Прогноз следующей смены для каждого доступного станка источника (или одного станка)."""
    visible = shifts_crud.visible_shifts(db, ctx.org.id, source.id, ctx.machines_with("production.read"))
    if machine_external_id is not None:
        machine = visible_machine(db, ctx, machine_external_id)
        visible = [s for s in visible if s.machine_id == machine.id]
    by_machine: dict[str, list] = {}
    for s in visible:
        by_machine.setdefault(s.machine.external_id, []).append(s)
    machines = []
    for name in sorted(by_machine):
        shifts = sorted(by_machine[name], key=lambda s: s.start)
        calcs = [metrics.compute(shift_input(db, s, with_cycles=False)) for s in shifts]
        machines.append(_machine_outlook(name, shifts[-1].product, shifts, calcs))
    log_event(log, logging.INFO, "forecast.outlook", source_id=source.id, machines=len(machines))
    return {"source": source.slug, "machine": machine_external_id, "machines": machines}
