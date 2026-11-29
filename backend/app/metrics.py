"""Чистые расчёты смены: время по состояниям, A/P/Q/OEE, полнота, потери и эпизоды замедления.

Формулы и контрольные значения — spec/docs/calculations_and_data.md. Коэффициенты хранятся долями 0..1,
длительности — секундами, количества — штуками. Неизвестное значение — None с причиной, а не 0.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta

# Цикл считается медленным, если длится дольше идеального на этот порог.
SLOW_THRESHOLD = 0.10


@dataclass
class Interval:
    start: datetime
    end: datetime


@dataclass
class StateIn:
    record_id: str
    start: datetime
    end: datetime | None  # None — состояние продолжается на момент as_of
    state: str


@dataclass
class CycleIn:
    cycle_no: int
    end: datetime
    duration_s: float
    produced: int


@dataclass
class QualityIn:
    scope: str
    produced: int
    rejected: int


@dataclass
class ShiftIn:
    start: datetime
    end: datetime
    planned_seconds: int
    ideal_cycle_s: float
    active_cavities: int
    target_good: int
    states: list[StateIn]
    breaks: list[Interval]
    quality: QualityIn | None
    cycles: list[CycleIn] = field(default_factory=list)
    as_of: datetime | None = None  # момент доступной истории для идущей смены (виртуальные часы эмулятора)

    @property
    def is_open(self) -> bool:
        return any(st.end is None for st in self.states) or (self.as_of is not None and self.as_of < self.end)

    @property
    def horizon(self) -> datetime:
        """Граница известного: as_of для идущей смены, иначе конец смены."""
        if self.as_of is not None:
            return min(self.as_of, self.end)
        ends = [st.end for st in self.states if st.end is not None]
        return (
            self.end if not any(st.end is None for st in self.states) else max(ends + [st.start for st in self.states])
        )


def _clip(a: Interval, w: Interval) -> Interval | None:
    s, e = max(a.start, w.start), min(a.end, w.end)
    return Interval(s, e) if e > s else None


def _union_seconds(intervals: list[Interval]) -> float:
    """Длительность объединения полуоткрытых интервалов: пересечения не считаются дважды."""
    total = 0.0
    cur: Interval | None = None
    for iv in sorted(intervals, key=lambda x: x.start):
        if cur is None or iv.start > cur.end:
            if cur is not None:
                total += (cur.end - cur.start).total_seconds()
            cur = Interval(iv.start, iv.end)
        else:
            cur.end = max(cur.end, iv.end)
    if cur is not None:
        total += (cur.end - cur.start).total_seconds()
    return total


def _subtract(iv: Interval, holes: list[Interval]) -> list[Interval]:
    parts = [iv]
    for h in holes:
        nxt = []
        for p in parts:
            if h.end <= p.start or h.start >= p.end:
                nxt.append(p)
                continue
            if h.start > p.start:
                nxt.append(Interval(p.start, h.start))
            if h.end < p.end:
                nxt.append(Interval(h.end, p.end))
        parts = nxt
    return parts


def state_seconds(shift: ShiftIn) -> dict[str, float]:
    """Секунды каждого состояния в плановом времени (окно смены без согласованных перерывов).

    Продолжающееся состояние учитывается до границы известного (as_of), будущее не домысливается.
    """
    window = Interval(shift.start, shift.horizon)
    out: dict[str, float] = {}
    for kind in ("RUN", "STOP", "NO_SIGNAL", "BREAK"):
        pieces: list[Interval] = []
        for st in shift.states:
            if st.state != kind:
                continue
            clipped = _clip(Interval(st.start, st.end or shift.horizon), window)
            if clipped is None:
                continue
            if kind == "BREAK":
                pieces.append(clipped)
            else:
                pieces.extend(_subtract(clipped, shift.breaks))
        out[kind] = _union_seconds(pieces)
    return out


def _ratio(num: float, den: float) -> float | None:
    return None if den == 0 else num / den


def compute(shift: ShiftIn) -> dict:
    t_plan = float(shift.planned_seconds)
    secs = state_seconds(shift)
    t_run, t_stop, t_unknown = secs["RUN"], secs["STOP"], secs["NO_SIGNAL"]
    per_unit = shift.ideal_cycle_s / shift.active_cavities  # идеальное время на изделие, с
    coverage = _ratio(t_plan - t_unknown, t_plan)

    q = shift.quality
    produced = q.produced if q else None
    rejected = q.rejected if q else None
    good = (q.produced - q.rejected) if q else None

    reasons: list[str] = []
    live = None
    if shift.is_open:
        reasons.append("shift_open")
        live = _live(shift, secs, per_unit)
    if t_unknown > 0:
        reasons.append("no_signal")
    if q is None:
        reasons.append("quality_missing")
    elif q.scope != "whole_shift":
        reasons.append("quality_partial_scope")
    complete = not reasons

    cycles_produced = sum(c.produced for c in shift.cycles)
    diagnostics: list[str] = []
    if q is not None and shift.cycles and cycles_produced != q.produced:
        diagnostics.append("cycles_quality_mismatch")
    if q is not None and q.rejected > q.produced:
        diagnostics.append("rejected_exceeds_produced")

    availability = performance = quality = oee = None
    fulfillment = shortfall = overrun = None
    losses = None
    if complete:
        availability = _ratio(t_run, t_plan)
        performance = _ratio(produced * per_unit, t_run) if t_run > 0 else None
        quality = _ratio(good, produced) if produced else None
        oee = _ratio(good * per_unit, t_plan)
        if performance is not None and performance > 1:
            diagnostics.append("performance_above_100")
        if shift.target_good > 0:
            fulfillment = good / shift.target_good
        shortfall = max(shift.target_good - good, 0)
        overrun = max(good - shift.target_good, 0)
        max_units = t_plan / per_unit
        losses = {
            "max_units": max_units,
            "stops_units": t_stop / per_unit,
            "slowdown_units": t_run / per_unit - produced,
            "scrap_units": rejected,
            "total_units": max_units - good,
        }

    return {
        "complete": complete,
        "open": shift.is_open,
        "live": live,
        "incomplete_reasons": reasons,
        "diagnostics": diagnostics,
        "planned_seconds": t_plan,
        "run_seconds": t_run,
        "stop_seconds": t_stop,
        "no_signal_seconds": t_unknown,
        "break_seconds": secs["BREAK"],
        "coverage": coverage,
        "ideal_cycle_s": shift.ideal_cycle_s,
        "active_cavities": shift.active_cavities,
        "ideal_seconds_per_unit": per_unit,
        "target_good": shift.target_good,
        "quality_scope": q.scope if q else None,
        "produced": produced,
        "rejected": rejected,
        "good": good,
        "cycles_produced": cycles_produced,
        "availability": availability,
        "performance": performance,
        "quality": quality,
        "oee": oee,
        "fulfillment": fulfillment,
        "shortfall": shortfall,
        "overrun": overrun,
        "losses": losses,
    }


def _live(shift: ShiftIn, secs: dict[str, float], per_unit: float) -> dict:
    """Показатели идущей смены на границе известного: только прошедшая часть, без будущего и без брака."""
    horizon = shift.horizon
    elapsed = _union_seconds(_subtract(Interval(shift.start, horizon), shift.breaks)) if horizon > shift.start else 0.0
    known = secs["RUN"] + secs["STOP"] + secs["NO_SIGNAL"]
    produced = sum(c.produced for c in shift.cycles)
    current = next((st for st in shift.states if st.end is None), None)
    return {
        "as_of": horizon,
        "planned_elapsed_seconds": elapsed,
        "unrecorded_seconds": max(elapsed - known, 0.0),
        "produced_cycles": produced,
        "availability": _ratio(secs["RUN"], elapsed),
        "performance": _ratio(produced * per_unit, secs["RUN"]) if secs["RUN"] > 0 else None,
        "pace_units_per_hour": _ratio(produced * 3600, secs["RUN"]) if secs["RUN"] > 0 else None,
        "current_state": current.state if current else None,
        "current_state_since": current.start if current else None,
        "progress": _ratio(elapsed, shift.planned_seconds),
    }


def slowdown_episodes(shift: ShiftIn, threshold: float = SLOW_THRESHOLD) -> list[dict]:
    """Непрерывные серии циклов дольше идеального более чем на threshold.

    Время в cycles.csv — завершение цикла; начало эпизода = завершение первого цикла минус его длительность.
    Серия рвётся, если между циклами есть разрыв (остановка, перерыв, нет данных).
    """
    limit = shift.ideal_cycle_s * (1 + threshold)
    per_unit = shift.ideal_cycle_s / shift.active_cavities
    episodes: list[dict] = []
    run: list[CycleIn] = []
    prev_end: datetime | None = None

    def flush():
        if not run:
            return
        first, last = run[0], run[-1]
        loss = sum(c.duration_s - shift.ideal_cycle_s for c in run)
        episodes.append(
            {
                "index": len(episodes) + 1,
                "start": first.end - timedelta(seconds=first.duration_s),
                "end": last.end,
                "first_cycle_no": first.cycle_no,
                "last_cycle_no": last.cycle_no,
                "cycles": len(run),
                "produced": sum(c.produced for c in run),
                "avg_duration_s": sum(c.duration_s for c in run) / len(run),
                "ideal_cycle_s": shift.ideal_cycle_s,
                "loss_seconds": loss,
                "loss_units": loss / per_unit,
            }
        )
        run.clear()

    for c in sorted(shift.cycles, key=lambda x: x.cycle_no):
        contiguous = (
            prev_end is not None and abs((c.end - timedelta(seconds=c.duration_s) - prev_end).total_seconds()) < 1
        )
        if c.duration_s > limit:
            if run and not contiguous:
                flush()
            run.append(c)
        else:
            flush()
        prev_end = c.end
    flush()
    return episodes


def category_minutes(stop_events: list[tuple[float, str | None]]) -> dict:
    """Распределение простоя по утверждённым причинам; без решения — «на проверке». Сумма = общий STOP."""
    out = {"failure": 0.0, "changeover": 0.0, "material_wait": 0.0, "other": 0.0, "pending": 0.0}
    for seconds, category in stop_events:
        out[category or "pending"] += seconds
    out["total"] = sum(v for k, v in out.items())
    return out
