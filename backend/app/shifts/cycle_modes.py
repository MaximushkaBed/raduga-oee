"""Кластеризация длительностей завершённых циклов одной смены. Итоги OEE и правила эпизодов независимы."""

from bisect import bisect_right
from dataclasses import dataclass
from math import fsum
from typing import Literal

from app.shifts.intervals import cycle_window_error
from app.shifts.metrics import Interval, ShiftIn, merged_intervals

# Пороги учебного анализа, а не нормативы предприятия. Одиночный выброс не образует режим.
MIN_SAMPLES = 12
MIN_GROUP_SIZE = 3
MIN_GROUP_SHARE = 0.1
MIN_EXPLAINED_VARIANCE = 0.8
MIN_GAP_SECONDS = 1.0
MIN_RELATIVE_GAP = 0.1


@dataclass(frozen=True, slots=True)
class CycleGroup:
    """Средняя длительность и число наблюдений в одной группе."""

    mean_s: float
    count: int


@dataclass(frozen=True, slots=True)
class CycleModes:
    """Два различимых режима длительности на наблюдаемом времени работы станка."""

    sample_size: int
    fast: CycleGroup
    slow: CycleGroup
    status: Literal["available"] = "available"
    method: Literal["kmeans_1d_v1"] = "kmeans_1d_v1"


@dataclass(frozen=True, slots=True)
class UnavailableCycleModes:
    """Размер доступной выборки и причина отсутствия двух различимых режимов."""

    sample_size: int
    reason: Literal["insufficient_cycles", "indistinct_modes"]
    status: Literal["unavailable"] = "unavailable"
    method: Literal["kmeans_1d_v1"] = "kmeans_1d_v1"


def _running_samples(shift: ShiftIn) -> list[float]:
    if not shift.cycles_loaded:
        return []
    horizon = shift.horizon
    running = []
    blocked = list(shift.breaks)
    for state in shift.states:
        interval = Interval(state.start, state.end or horizon)
        if interval.start < interval.end:
            (running if state.state == "RUN" else blocked).append(interval)
    runs = merged_intervals(running)
    exclusions = merged_intervals(blocked)
    starts = [iv.start for iv in runs]
    ends = [iv.end for iv in exclusions]
    samples = []
    for cycle in shift.cycles:
        if cycle_window_error(shift.start, horizon, cycle.end, cycle.duration_s):
            continue
        start = cycle.start
        run = bisect_right(starts, start) - 1
        if run < 0 or runs[run].end < cycle.end:
            continue
        # Даже при противоречивой ленте пересечение с NO_SIGNAL/STOP/перерывом исключает цикл.
        after = bisect_right(ends, start)
        if after == len(exclusions) or exclusions[after].start >= cycle.end:
            samples.append(cycle.duration_s)
    return sorted(samples)


def fit_cycle_modes(shift: ShiftIn) -> CycleModes | UnavailableCycleModes:
    """Находит оптимальные центры k-means для k=2; малые, близкие и слабо разделённые группы скрыты."""
    values = _running_samples(shift)
    n = len(values)
    if n < MIN_SAMPLES:
        return UnavailableCycleModes(n, "insufficient_cycles")
    mean = fsum(values) / n
    total = fsum((x - mean) ** 2 for x in values)
    best_gain = 0.0
    split = 0
    deviation = 0.0
    # Оптимальные группы на прямой смежны. Максимум межгруппового разброса
    # соответствует минимуму суммы квадратов до центров. Равные длительности не делим.
    for count in range(1, n):
        deviation += values[count - 1] - mean
        if values[count - 1] == values[count]:
            continue
        gain = n * deviation**2 / (count * (n - count))
        if gain > best_gain:
            best_gain, split = gain, count
    if min(split, n - split) < max(MIN_GROUP_SIZE, n * MIN_GROUP_SHARE) or best_gain < MIN_EXPLAINED_VARIANCE * total:
        return UnavailableCycleModes(n, "indistinct_modes")
    fast = CycleGroup(fsum(values[:split]) / split, split)
    slow = CycleGroup(fsum(values[split:]) / (n - split), n - split)
    if slow.mean_s - fast.mean_s < max(MIN_GAP_SECONDS, MIN_RELATIVE_GAP * fast.mean_s):
        return UnavailableCycleModes(n, "indistinct_modes")
    return CycleModes(n, fast, slow)
