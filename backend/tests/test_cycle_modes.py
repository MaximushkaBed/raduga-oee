"""Локальное обучение на циклах: разделение групп, недостаточные данные и границы наблюдаемой работы."""

from datetime import UTC, datetime, timedelta

import pytest

from app.shifts.cycle_modes import CycleGroup, CycleModes, UnavailableCycleModes, fit_cycle_modes
from app.shifts.metrics import CycleIn, Interval, ShiftIn, StateIn


def _shift(durations: list[float]) -> ShiftIn:
    start = datetime(2026, 11, 1, tzinfo=UTC)
    tick = start
    cycles = []
    for no, seconds in enumerate(durations, 1):
        tick += timedelta(seconds=seconds)
        cycles.append(CycleIn(no, tick, seconds, 2))
    return ShiftIn(
        start,
        tick,
        int((tick - start).total_seconds()),
        30,
        2,
        1500,
        [StateIn("run", start, tick, "RUN")],
        [],
        None,
        cycles,
    )


def test_two_centres_fit_observations_independently_of_input_order():
    shift = _shift([22, 32, 24, 34] * 4)
    expected = CycleModes(16, CycleGroup(23, 8), CycleGroup(33, 8))
    assert fit_cycle_modes(shift) == expected
    shift.cycles.reverse()
    assert fit_cycle_modes(shift) == expected


@pytest.mark.parametrize(
    ("durations", "reason"),
    [
        ([30, 40] * 5, "insufficient_cycles"),
        ([30] * 20, "indistinct_modes"),
        ([30] * 19 + [60], "indistinct_modes"),
        ([30, 30.8] * 10, "indistinct_modes"),
        (list(range(20, 40)), "indistinct_modes"),
    ],
)
def test_unreliable_modes_report_reason(durations, reason):
    assert fit_cycle_modes(_shift(durations)) == UnavailableCycleModes(len(durations), reason)


def test_sample_includes_only_cycles_wholly_inside_observed_run():
    shift = _shift([20, 40] * 12)
    cycles = shift.cycles
    shift.as_of = cycles[19].end
    shift.breaks = [Interval(cycles[0].start, cycles[0].end)]
    shift.states.extend(
        [
            StateIn("gap", cycles[2].start + timedelta(seconds=1), cycles[3].end - timedelta(seconds=1), "NO_SIGNAL"),
            StateIn("stop", cycles[5].start, cycles[5].end, "STOP"),
        ]
    )
    cycles.append(CycleIn(99, shift.start, float("nan"), 2))
    assert fit_cycle_modes(shift) == CycleModes(16, CycleGroup(20, 8), CycleGroup(40, 8))
    shift.cycles_loaded = False
    assert fit_cycle_modes(shift) == UnavailableCycleModes(0, "insufficient_cycles")
