"""Расчёт выпуска при изменении длительности медленных циклов завершённой смены."""

from bisect import bisect_left, bisect_right
from dataclasses import dataclass
from operator import attrgetter

from app.shifts.metrics import (
    Interval,
    ShiftIn,
    SlowdownDetector,
    compute,
    merged_intervals,
    overall_equipment_effectiveness,
    planned_union_seconds,
    slowdown_episodes,
)


class ComparisonUnavailable(ValueError):
    """Причина, по которой сравнение нельзя построить по данным смены."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def _complete_facts(shift: ShiftIn) -> dict:
    calc = compute(shift)
    if not calc["complete"]:
        raise ComparisonUnavailable(
            "incomplete_shift", "Смена с неполными данными: расчёт «без замедлений» не выполняется."
        )
    # ОТК уже может подтвердить итог, пока шлюз догружает циклы. Сравнивать выпуск
    # по всей смене с вариантом, построенным по части циклов, в этот момент нельзя.
    if calc["produced"] and calc["cycles_produced"] != calc["produced"]:
        raise ComparisonUnavailable(
            "cycles_quality_mismatch", "Выпуск по циклам расходится со сводкой ОТК. Проверьте полноту поставки."
        )
    return calc


def _extra_units(seconds: float, produced: float, target: float, cavities: int) -> float:
    return seconds / (target / cavities) - produced


def without_slowdowns(shift: ShiftIn, target_cycle_s: float | None = None) -> dict:
    """Меняет длительность медленных циклов, сохраняя план, простой и фактическую долю брака.

    По умолчанию эпизоды пересчитываются на идеальный цикл. Для неполной смены
    или смены без эпизодов сравнение недоступно. Количество изделий не округляется.
    """
    calc = _complete_facts(shift)
    episodes = slowdown_episodes(shift)
    ideal, cavities = shift.ideal_cycle_s, shift.active_cavities
    target = float(target_cycle_s) if target_cycle_s is not None else ideal
    if not episodes:
        raise ComparisonUnavailable("no_slowdown", "В смене нет эпизодов замедления.")
    # средний цикл в эпизодах, взвешенный числом циклов, — верхняя граница целевого цикла
    slow_time_s = sum(ep["avg_duration_s"] * ep["cycles"] for ep in episodes)
    slow_avg = slow_time_s / sum(ep["cycles"] for ep in episodes)
    if not (ideal <= target <= slow_avg):
        raise ComparisonUnavailable("invalid_condition", f"Целевой цикл должен быть от {ideal:g} до {slow_avg:g} с.")
    # Эпизод уже содержит выпуск и средний цикл. Номера циклов могут иметь пропуски.
    slow_produced = sum(ep["produced"] for ep in episodes)
    if not calc["produced"]:
        raise ComparisonUnavailable("unknown_reject_rate", "В сводке ОТК нет выпуска для расчёта доли брака.")
    produced_new = calc["produced"] + _extra_units(slow_time_s, slow_produced, target, cavities)
    reject_rate = calc["rejected"] / calc["produced"]
    rejected_new = produced_new * reject_rate
    good_new = produced_new - rejected_new
    ideal_per_unit = ideal / cavities  # tизд, секунды на штуку
    new = {
        "produced": produced_new,
        "rejected": rejected_new,
        "good": good_new,
        "fulfillment": good_new / shift.target_good if shift.target_good else None,
        "oee": overall_equipment_effectiveness(good_new, ideal_per_unit, calc["planned_seconds"]),
        "stop_seconds": calc["stop_seconds"],
        "reject_rate": reject_rate,
    }
    old = {k: calc[k] for k in ("produced", "rejected", "good", "fulfillment", "oee", "stop_seconds")} | {
        "reject_rate": reject_rate
    }
    return {
        "condition": {
            "slow_cycle_s": slow_avg,
            "target_cycle_s": target,
            "ideal_cycle_s": ideal,
            "episodes": len(episodes),
        },
        "kept": {
            "planned_seconds": calc["planned_seconds"],
            "run_seconds": calc["run_seconds"],
            "ideal_cycle_s": ideal,
            "active_cavities": cavities,
            "reject_rate": reject_rate,
        },
        "original": old,
        "scenario": new,
        "delta_good": good_new - calc["good"],
    }


@dataclass(frozen=True)
class ShiftRecovery:
    """Измеренные потери одной смены для сравнения нескольких условий на одном снимке."""

    target_good: int
    produced: int
    good: int
    ideal_cycle_s: float
    cavities: int
    confirmed_seconds: float
    slow_cycle_s: float | None
    slow_seconds: float
    slow_produced: float

    @classmethod
    def from_shift(cls, shift: ShiftIn, confirmed: set[str]) -> "ShiftRecovery":
        """Исключает перерывы и учитывает пересечения серий и остановок один раз."""
        calc = _complete_facts(shift)
        if not calc["produced"]:
            raise ComparisonUnavailable("unknown_reject_rate", "В сводке ОТК нет выпуска для расчёта доли годных.")
        window = Interval(shift.start, shift.end)
        stops = [st for st in shift.states if st.state == "STOP" and st.end]
        available = planned_union_seconds(
            [Interval(st.start, st.end) for st in stops if st.record_id in confirmed], window, shift.breaks
        )
        excluded = merged_intervals(shift.breaks + [Interval(st.start, st.end) for st in stops])
        seconds = units = cycles = 0.0
        covered_until = shift.start
        detector = SlowdownDetector(shift.start, shift.end, shift.ideal_cycle_s, shift.active_cavities)
        slow = (cycle for cycle in shift.cycles if detector.is_slow(cycle))
        for cycle in sorted(slow, key=lambda c: (c.start, c.cycle_no)):
            start = max(cycle.start, covered_until)
            if cycle.end <= start:
                continue
            # Маска упорядочена и не пересекается: для цикла нужны только попавшие в его границы исключения.
            left = bisect_right(excluded, start, key=attrgetter("end"))
            right = bisect_left(excluded, cycle.end, key=attrgetter("start"))
            counted = planned_union_seconds([Interval(start, cycle.end)], window, excluded[left:right])
            covered_until = cycle.end
            share = counted / cycle.duration_s
            seconds += counted
            units += cycle.produced * share
            cycles += share
        return cls(
            shift.target_good,
            calc["produced"],
            calc["good"],
            shift.ideal_cycle_s,
            shift.active_cavities,
            available,
            seconds / cycles if cycles else None,
            seconds,
            units,
        )

    @property
    def good_share(self) -> float:
        """Наблюдаемая доля годных из сводки ОТК сохраняется в обоих вариантах."""
        return self.good / self.produced

    def estimate(self, stop_percent: float, pace_percent: float) -> dict:
        """Доля простоя возвращается на нормативном цикле; целевой цикл серии приближается к нормативу."""
        if not (0 <= stop_percent <= 100 and 0 <= pace_percent <= 100):
            raise ComparisonUnavailable("invalid_condition", "Обе доли должны быть от 0 до 100%.")
        recovered = self.confirmed_seconds * stop_percent / 100
        target = self.slow_cycle_s
        extra = 0.0
        if target is not None and pace_percent:
            target -= (target - self.ideal_cycle_s) * pace_percent / 100
            extra = _extra_units(self.slow_seconds, self.slow_produced, target, self.cavities)
        delta = extra + recovered / self.ideal_cycle_s * self.cavities
        good = self.good + delta * self.good_share
        return {
            "stop_percent": stop_percent,
            "pace_percent": pace_percent,
            "recovered_stop_seconds": recovered,
            "target_cycle_s": target,
            "produced": self.produced + delta,
            "good": good,
            "remaining_good": max(0.0, self.target_good - good),
        }
