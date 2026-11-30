"""Чистые расчёты смены: время по состояниям, A/P/Q/OEE, полнота, потери и эпизоды замедления.

Единственный источник производственных чисел: экран смены, сводка руководителя, эмулятор, прогноз и
расчёт «без замедлений» вызывают эти функции, а не считают сами.
См. spec/docs/calculations_and_data.md; формулы и контрольные значения —
spec/docs/calculations_and_data.md.

Единицы: коэффициенты — доли 0..1 без округления (округляет только интерфейс), длительности — секунды,
количества — штуки. Неизвестное — None с кодом причины, а не 0: NO_SIGNAL означает «нет данных», а не простой.

Модуль не ходит в БД, не знает о правах и не вызывает ИИ: на вход — простые структуры (ShiftIn),
на выход — словари с числами и их основаниями.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Literal

from app.shifts.intervals import cycle_window_error

# Цикл считается медленным, если длится дольше идеального больше чем на эту долю.
# Проектное допущение команды, а не норма завода (ADR-0004).
SLOW_THRESHOLD = 0.10

# Соседние циклы считаются идущими подряд, если начало следующего отстоит от конца предыдущего
# меньше чем на эту величину, с: время в cycles.csv записано с точностью до долей секунды.
CONTIGUITY_TOLERANCE_S = 1.0

STATE_KINDS = ("RUN", "STOP", "NO_SIGNAL", "BREAK")


@dataclass
class Interval:
    """Полуоткрытый интервал времени [start, end)."""

    start: datetime
    end: datetime


@dataclass
class StateIn:
    """Запись ленты состояний станка (RUN / STOP / NO_SIGNAL / BREAK)."""

    record_id: str
    start: datetime
    end: datetime | None  # None — состояние продолжается на момент as_of, его конец ещё неизвестен
    state: str


@dataclass
class CycleIn:
    """Завершённый цикл литья: end — момент завершения, duration_s — длительность, с; produced — штук."""

    cycle_no: int
    end: datetime
    duration_s: float
    produced: int

    @property
    def start(self) -> datetime:
        """Начало по времени завершения и длительности проверенного цикла, в UTC."""
        return self.end.astimezone(UTC) - timedelta(seconds=self.duration_s)

    def follows(self, previous: CycleIn) -> bool:
        """Циклы непрерывны, когда соседствуют по номеру и по времени с учётом точности источника."""
        return (
            self.cycle_no == previous.cycle_no + 1
            and abs((self.start - previous.end).total_seconds()) < CONTIGUITY_TOLERANCE_S
        )


@dataclass
class QualityIn:
    """Сводка ОТК: scope = whole_shift (вся смена) или observed_cycles_only (только наблюдаемая часть)."""

    scope: str
    produced: int
    rejected: int


@dataclass
class ShiftIn:
    """Всё, что нужно для расчёта одной смены; planned_seconds уже без перерывов (так задано в shifts.csv)."""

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

    awaiting_shift_end: bool = False  # внешний поток ещё не подтвердил закрытие смены

    cycles_loaded: bool = True  # облегчённые выборки для прогноза и решения мастера пропускают циклы

    @property
    def is_open(self) -> bool:
        """Смена ещё идёт: есть незакрытое состояние или виртуальные часы не дошли до её конца."""
        return (
            self.awaiting_shift_end
            or any(st.end is None for st in self.states)
            or (self.as_of is not None and self.as_of < self.end)
        )

    @property
    def horizon(self) -> datetime:
        """Граница известного: as_of для идущей смены, иначе конец смены."""
        return observation_horizon(self.end, self.states, self.as_of)


def observation_horizon(end: datetime, states: Sequence[StateIn], as_of: datetime | None) -> datetime:
    """Ограничивает доступную историю часами источника либо последним известным состоянием."""
    if as_of is not None:
        return min(as_of, end)
    if all(st.end is not None for st in states):
        return end
    # При открытом состоянии без часов источника известны лишь начала и завершённые концы наблюдений.
    return max(max(st.start, st.end or st.start) for st in states)


def _clip(interval: Interval, window: Interval) -> Interval | None:
    """Пересечение интервала с окном; None, если пересечение пустое."""
    start, end = max(interval.start, window.start), min(interval.end, window.end)
    return Interval(start, end) if end > start else None


def merged_intervals(intervals: list[Interval]) -> list[Interval]:
    """Непересекающиеся интервалы в порядке времени. Исходные записи сохраняют свои границы."""
    merged: list[Interval] = []
    for iv in sorted(intervals, key=lambda x: x.start):
        if not merged or iv.start > merged[-1].end:
            merged.append(Interval(iv.start, iv.end))
        else:
            merged[-1].end = max(merged[-1].end, iv.end)
    return merged


def _union_seconds(intervals: list[Interval]) -> float:
    """Длительность объединения полуоткрытых интервалов, с."""
    return sum(((iv.end - iv.start).total_seconds() for iv in merged_intervals(intervals)), 0.0)


def _subtract(iv: Interval, holes: list[Interval]) -> list[Interval]:
    """Части интервала вне «дыр» (перерывов); дыры могут пересекаться между собой и выходить за границы."""
    parts = [iv]
    for hole in holes:
        remaining = []
        for part in parts:
            if hole.end <= part.start or hole.start >= part.end:
                remaining.append(part)
                continue
            if hole.start > part.start:
                remaining.append(Interval(part.start, hole.start))
            if hole.end < part.end:
                remaining.append(Interval(hole.end, part.end))
        parts = remaining
    return parts


def state_timeline(shift: ShiftIn) -> list[dict]:
    """Лента состояний смены для мини-графика хода смены: состояние и границы, по времени.

    Только окно смены до границы известного (horizon): открытое состояние идущей смены обрезается
    на последнем известном моменте, записи вне смены отбрасываются. Пропуски в ленте не заполняются —
    интерфейс показывает их пустыми, неизвестное не выдаётся за работу или простой.
    """
    window = Interval(shift.start, shift.horizon)
    out = []
    for st in sorted(shift.states, key=lambda s: s.start):
        iv = _clip(Interval(st.start, st.end or shift.horizon), window)
        if iv is not None:
            out.append({"state": st.state, "start": iv.start, "end": iv.end})
    return out


def state_seconds(shift: ShiftIn) -> dict[str, float]:
    """Секунды каждого состояния в плановом времени (окно смены без согласованных перерывов).

    Продолжающееся состояние учитывается до границы известного (as_of), будущее не домысливается.
    """
    window = Interval(shift.start, shift.horizon)
    out: dict[str, float] = {}
    for kind in STATE_KINDS:
        pieces: list[Interval] = []
        for st in shift.states:
            if st.state != kind:
                continue
            clipped = _clip(Interval(st.start, st.end or shift.horizon), window)
            if clipped is None:
                continue
            if kind == "BREAK":
                # Состояние BREAK и есть перерыв: вычитание перерывов обнулило бы его.
                pieces.append(clipped)
            else:
                # Перерыв уже исключён из planned_seconds — RUN/STOP внутри него не должны попасть в план.
                pieces.extend(_subtract(clipped, shift.breaks))
        out[kind] = _union_seconds(pieces)
    return out


def _ratio(num: float, den: float) -> float | None:
    """num / den; при нулевом знаменателе — None («не определено»), а не 0 и не исключение."""
    return None if den == 0 else num / den


def overall_equipment_effectiveness(good: float, seconds_per_unit: float, planned_seconds: float) -> float | None:
    """Доля планового времени, за которую при идеальном темпе можно изготовить годные изделия."""
    return _ratio(good * seconds_per_unit, planned_seconds)


def compute(shift: ShiftIn) -> dict:
    """Итоги смены: секунды по состояниям, A/P/Q/OEE (доли 0..1), выполнение задания и потери в штуках.

    Итоговые показатели заполняются только для полной смены (закрыта, нет NO_SIGNAL, сводка ОТК —
    whole_shift); иначе они None, а коды причин — в incomplete_reasons. Для идущей смены отдельно
    считается live (только прошедшая часть). diagnostics — подозрительные, но не блокирующие расхождения.
    """
    t_plan = float(shift.planned_seconds)
    secs = state_seconds(shift)
    t_run, t_stop, t_unknown = secs["RUN"], secs["STOP"], secs["NO_SIGNAL"]
    per_unit = shift.ideal_cycle_s / shift.active_cavities  # идеальное время на одно изделие, с
    window = Interval(shift.start, shift.horizon)
    elapsed = _union_seconds(_subtract(window, shift.breaks)) if window.end > window.start else 0.0
    known = t_run + t_stop
    unrecorded = max(0.0, round(elapsed - known - t_unknown, 6))
    # Поле coverage относится к итоговой смене. В live знаменатель ограничен временем последнего факта.
    coverage = None if shift.is_open else _ratio(known, t_plan)

    # Выпуск и брак берутся из сводки ОТК, а не суммируются по циклам (calculations_and_data.md);
    # расхождение с циклами — только диагностика.
    summary = shift.quality
    produced = summary.produced if summary else None
    rejected = summary.rejected if summary else None
    good = (summary.produced - summary.rejected) if summary else None

    cycles_produced = sum(c.produced for c in shift.cycles) if shift.cycles_loaded else None
    reasons: list[str] = []
    live = None
    if shift.is_open:
        reasons.append("shift_open")
        if shift.awaiting_shift_end and shift.horizon >= shift.end:
            reasons.append("missing_shift_end")
        live = _live(shift, secs, per_unit, elapsed, unrecorded, cycles_produced)
    elif abs(elapsed - t_plan) > 1e-6:
        reasons.append("planned_time_mismatch")
        coverage = None
    if unrecorded > 0:
        reasons.append("state_data_missing")
    if t_unknown > 0:
        reasons.append("no_signal")
    if summary is None:
        reasons.append("quality_missing")
    elif summary.scope != "whole_shift":
        reasons.append("quality_partial_scope")
    complete = not reasons

    diagnostics: list[str] = []
    if summary is not None and cycles_produced is not None and cycles_produced != summary.produced:
        diagnostics.append("cycles_quality_mismatch")
    if summary is not None and summary.rejected > summary.produced:
        diagnostics.append("rejected_exceeds_produced")

    availability = performance = quality = oee = None
    fulfillment = shortfall = overrun = None
    losses = None
    if complete:
        availability = _ratio(t_run, t_plan)
        performance = _ratio(produced * per_unit, t_run) if t_run > 0 else None
        quality = _ratio(good, produced) if produced else None
        # Тождественно A × P × Q, но считается напрямую: определено и при t_run = 0 или produced = 0.
        oee = overall_equipment_effectiveness(good, per_unit, t_plan)
        if performance is not None and performance > 1:
            diagnostics.append("performance_above_100")
        if shift.target_good > 0:
            fulfillment = good / shift.target_good
        # Недовыпуск и перевыпуск — по точным штукам, не по округлённому проценту выполнения (S08).
        shortfall = max(shift.target_good - good, 0)
        overrun = max(good - shift.target_good, 0)
        # Потери в изделиях относительно теоретического максимума T_план / t_изд — это другая база,
        # чем недовыпуск к заданию. Строки не округляются, чтобы сумма сходилась.
        max_units = t_plan / per_unit
        losses = {
            "max_units": max_units,
            "stops_units": t_stop / per_unit,
            "slowdown_units": t_run / per_unit - produced,  # потери темпа: T_run / t_изд − N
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
        "unrecorded_seconds": unrecorded,
        "break_seconds": secs["BREAK"],
        "coverage": coverage,
        "ideal_cycle_s": shift.ideal_cycle_s,
        "active_cavities": shift.active_cavities,
        "ideal_seconds_per_unit": per_unit,
        "target_good": shift.target_good,
        "quality_scope": summary.scope if summary else None,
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


@dataclass(frozen=True, slots=True)
class ObservedOee:
    """OEE за известное плановое время. Секунды включают работу и остановки."""

    oee: float
    observed_seconds: float


@dataclass(frozen=True, slots=True)
class UnavailableObservedOee:
    """Причина, по которой выпуск ОТК нельзя отнести к известному времени."""

    reason: Literal["quality_missing", "quality_scope", "state_coverage", "cycle_coverage", "quality_mismatch"]
    oee: None = None


def _covers_once(parts: list[Interval], expected: list[Interval]) -> bool:
    ordered = sorted(parts, key=lambda iv: iv.start)
    if any(a.end > b.start for a, b in zip(ordered, ordered[1:], strict=False)):
        return False
    return merged_intervals(ordered) == merged_intervals(expected)


def observed_period(shift: ShiftIn, calc: dict) -> ObservedOee | UnavailableObservedOee | None:
    """Для закрытой неполной смены сопоставляет плановые интервалы, зарегистрированные циклы и ОТК."""
    if calc["complete"] or calc["open"]:
        return None
    if shift.quality is None:
        return UnavailableObservedOee("quality_missing")
    if shift.quality.scope != "observed_cycles_only":
        return UnavailableObservedOee("quality_scope")

    window = Interval(shift.start, shift.end)
    planned = _subtract(window, shift.breaks)
    timeline: list[Interval] = []
    running: list[Interval] = []
    for st in shift.states:
        if st.state not in ("RUN", "STOP", "NO_SIGNAL"):
            continue
        interval = _clip(Interval(st.start, st.end or shift.horizon), window)
        if interval:
            parts = _subtract(interval, shift.breaks)
            timeline.extend(parts)
            if st.state == "RUN":
                running.extend(parts)
    known = calc["run_seconds"] + calc["stop_seconds"]
    oee = overall_equipment_effectiveness(calc["good"], calc["ideal_seconds_per_unit"], known)
    if oee is None or "planned_time_mismatch" in calc["incomplete_reasons"] or not _covers_once(timeline, planned):
        return UnavailableObservedOee("state_coverage")
    if not shift.cycles_loaded:
        return UnavailableObservedOee("cycle_coverage")
    if {"cycles_quality_mismatch", "rejected_exceeds_produced"}.intersection(calc["diagnostics"]):
        return UnavailableObservedOee("quality_mismatch")

    # Совпадения количества изделий мало: тот же выпуск мог прийти из другого интервала.
    cycles = []
    for cycle in shift.cycles:
        if cycle_window_error(shift.start, shift.end, cycle.end, cycle.duration_s):
            return UnavailableObservedOee("cycle_coverage")
        cycles.append(Interval(cycle.start, cycle.end))
    if not _covers_once(cycles, running):
        return UnavailableObservedOee("cycle_coverage")
    return ObservedOee(oee, known)


def _live(
    shift: ShiftIn, secs: dict[str, float], per_unit: float, elapsed: float, unrecorded: float, produced: int | None
) -> dict:
    """Показатели идущей смены на границе известного: только прошедшая часть, без будущего и без брака.

    Брака нет, потому что сводка ОТК приходит в конце смены; выпуск — по уже завершённым циклам.
    """
    horizon = shift.horizon
    current = next((st for st in shift.states if st.end is None), None)
    run_s = secs["RUN"]
    return {
        "as_of": horizon,
        "planned_elapsed_seconds": elapsed,
        # Прошедшее плановое время, для которого ещё не пришло ни одной записи состояния.
        "unrecorded_seconds": unrecorded,
        "coverage": _ratio(secs["RUN"] + secs["STOP"], elapsed),
        "produced_cycles": produced,
        "availability": _ratio(run_s, elapsed),
        "performance": _ratio(produced * per_unit, run_s) if produced is not None and run_s > 0 else None,
        "pace_units_per_hour": _ratio(produced * 3600, run_s) if produced is not None and run_s > 0 else None,
        "current_state": current.state if current else None,
        "current_state_since": current.start if current else None,
        "progress": _ratio(elapsed, shift.planned_seconds),
    }


@dataclass(frozen=True, slots=True)
class SlowdownDetector:
    """Детектор одной смены. Границы смены и норматив общие для всех её эпизодов (ADR-0004)."""

    start: datetime
    end: datetime
    ideal_cycle_s: float
    active_cavities: int

    def is_slow(self, cycle: CycleIn, threshold: float = SLOW_THRESHOLD) -> bool:
        """Проверяет превышение норматива и принадлежность всего цикла смене."""
        return (
            cycle.duration_s > self.ideal_cycle_s * (1 + threshold)
            and cycle_window_error(self.start, self.end, cycle.end, cycle.duration_s) is None
        )

    def detect(self, cycles: Iterable[CycleIn], threshold: float = SLOW_THRESHOLD) -> list[dict]:
        """Собирает серии медленных циклов по номеру. Разрыв или цикл за границами смены завершает серию."""
        episodes: list[dict] = []
        series: list[CycleIn] = []
        for cycle in sorted(cycles, key=lambda c: c.cycle_no):
            slow = self.is_slow(cycle, threshold)
            if series and (not slow or not cycle.follows(series[-1])):
                episodes.append(self._episode(len(episodes) + 1, series))
                series.clear()
            if slow:
                series.append(cycle)
        if series:
            episodes.append(self._episode(len(episodes) + 1, series))
        return episodes

    def _episode(self, index: int, series: list[CycleIn]) -> dict:
        # Потери — время сверх норматива тех же циклов. Простой между сериями сюда не входит.
        first, last = series[0], series[-1]
        loss = sum(c.duration_s - self.ideal_cycle_s for c in series)
        return {
            "index": index,
            "start": first.start,
            "end": last.end,
            "first_cycle_no": first.cycle_no,
            "last_cycle_no": last.cycle_no,
            "cycles": len(series),
            "produced": sum(c.produced for c in series),
            "avg_duration_s": sum(c.duration_s for c in series) / len(series),
            "ideal_cycle_s": self.ideal_cycle_s,
            "loss_seconds": loss,
            "loss_units": loss / (self.ideal_cycle_s / self.active_cavities),
        }


def slowdown_episodes(shift: ShiftIn, threshold: float = SLOW_THRESHOLD) -> list[dict]:
    """Определяет эпизоды по уже загруженным циклам полного разбора смены."""
    detector = SlowdownDetector(shift.start, shift.end, shift.ideal_cycle_s, shift.active_cavities)
    return detector.detect(shift.cycles, threshold)


def planned_union_seconds(intervals: list[Interval], window: Interval, exclusions: list[Interval]) -> float:
    """Секунды объединения интервалов в окне за вычетом перерывов и прочих исключений."""
    parts = []
    for interval in intervals:
        if clipped := _clip(interval, window):
            parts.extend(_subtract(clipped, exclusions))
    return _union_seconds(parts)


def planned_stop_seconds(stop: Interval, window: Interval, breaks: list[Interval]) -> float:
    """Учтённая часть STOP в доступном окне смены за вычетом плановых перерывов."""
    return planned_union_seconds([stop], window, breaks)


def downtime_by_category_seconds(shift: ShiftIn, categories: dict[str, str]) -> dict[str, float]:
    """Распределяет плановые секунды STOP по решениям для исходных записей состояний.

    Незакрытый STOP и закрытая остановка без решения остаются на проверке. Интервал разбора
    может включать перерыв, но эти секунды исключаются из потерь так же, как при расчёте OEE.
    """
    out = {"failure": 0.0, "changeover": 0.0, "material_wait": 0.0, "other": 0.0, "pending": 0.0}
    window = Interval(shift.start, shift.horizon)
    for state in shift.states:
        if state.state == "STOP":
            stop = Interval(state.start, state.end or window.end)
            out[categories.get(state.record_id, "pending")] += planned_stop_seconds(stop, window, shift.breaks)
    out["total"] = sum(out.values())
    return out
