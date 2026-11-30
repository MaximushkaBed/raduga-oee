"""Арифметика смен против spec/contracts/expected_metrics.json и контрольных примеров (D02–D13)."""

import json
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlalchemy import select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.shifts import metrics
from app.shifts.comparison import ComparisonUnavailable, without_slowdowns
from app.shifts.queries import shift_input

EXPECTED = json.loads(
    (Path(__file__).resolve().parents[2] / "spec" / "contracts" / "expected_metrics.json").read_text(encoding="utf-8")
)


def _shift(external_id: str):
    s = dbmod.session_factory()()
    org = s.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
    src = s.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == "training-01"))
    sh = s.scalar(select(Shift).where(Shift.source_id == src.id, Shift.external_id == external_id))
    return s, sh


@pytest.mark.parametrize("exp", EXPECTED["shifts"], ids=lambda e: e["shift"])
def test_all_shifts_match_expected(exp):
    s, sh = _shift(exp["shift"])
    c = metrics.compute(shift_input(s, sh))
    s.close()
    assert sh.machine.external_id == exp["machine"]
    for key in (
        "run_seconds",
        "stop_seconds",
        "no_signal_seconds",
        "good",
        "rejected",
        "produced",
        "planned_seconds",
        "coverage",
    ):
        assert c[key] == pytest.approx(exp[key]), key
    assert c["quality_scope"] == exp["quality_scope"]
    for key in ("availability", "performance", "quality", "oee", "fulfillment"):
        if exp[key] is None:
            assert c[key] is None, key
        else:
            assert c[key] == pytest.approx(exp[key]), key


def test_s01_control_values():
    s, sh = _shift("S01")
    inp = shift_input(s, sh)
    s.close()
    c = metrics.compute(inp)
    assert (c["planned_seconds"], c["run_seconds"], c["stop_seconds"]) == (27000, 24000, 3000)
    assert (c["produced"], c["rejected"], c["good"], c["target_good"], c["shortfall"]) == (1440, 72, 1368, 1500, 132)
    assert c["oee"] == pytest.approx(0.76)
    assert c["fulfillment"] == pytest.approx(0.912)
    L = c["losses"]
    assert (L["max_units"], L["stops_units"], L["slowdown_units"], L["scrap_units"], L["total_units"]) == pytest.approx(
        (1800, 200, 160, 72, 432)
    )
    assert len(inp.cycles) == 720


def test_s01_slowdown_episodes():
    s, sh = _shift("S01")
    eps = metrics.slowdown_episodes(shift_input(s, sh))
    s.close()
    assert len(eps) == 4
    first = eps[0]
    local = timezone(timedelta(hours=5))
    assert first["start"].astimezone(local).strftime("%H:%M:%S") == "08:43:30"
    assert first["end"].astimezone(local).strftime("%H:%M:%S") == "09:23:30"
    assert (first["cycles"], first["produced"], first["loss_seconds"], first["loss_units"]) == (60, 120, 600, 40)
    assert [e["start"].astimezone(local).strftime("%H:%M") for e in eps] == ["08:43", "10:52", "12:59", "14:59"]


def test_s08_shortfall_one_despite_rounding():
    s, sh = _shift("S08")
    c = metrics.compute(shift_input(s, sh))
    s.close()
    assert c["good"] == 3649 and c["shortfall"] == 1
    assert round(c["fulfillment"] * 100, 1) == 100.0


def test_s10_incomplete_has_no_full_metrics():
    s, sh = _shift("S10")
    c = metrics.compute(shift_input(s, sh))
    s.close()
    assert not c["complete"]
    assert set(c["incomplete_reasons"]) == {"no_signal", "quality_partial_scope"}
    assert c["no_signal_seconds"] == 6000
    assert c["coverage"] == pytest.approx(350 / 450)
    assert c["oee"] is None and c["fulfillment"] is None and c["shortfall"] is None and c["losses"] is None
    assert c["good"] == 2757


def test_observed_period_requires_matching_time_and_quality():
    from dataclasses import replace

    t = datetime(2026, 11, 1, tzinfo=UTC)
    run_end = t + timedelta(minutes=1)
    end = t + timedelta(minutes=2)
    run = metrics.StateIn("r", t, run_end, "RUN")
    gap = metrics.StateIn("g", run_end, end, "NO_SIGNAL")
    cycle = metrics.CycleIn(1, run_end, 60, 2)
    counts = metrics.QualityIn("observed_cycles_only", 2, 1)
    shift = metrics.ShiftIn(t, end, 120, 60, 2, 3, [run, gap], [], counts, [cycle])

    def observed(**changes):
        candidate = replace(shift, **changes)
        return metrics.observed_period(candidate, metrics.compute(candidate))

    assert observed() == metrics.ObservedOee(0.5, 60)
    assert observed(quality=replace(counts, rejected=2)) == metrics.ObservedOee(0, 60)
    assert observed(as_of=run_end) is None
    assert observed(quality=None).reason == "quality_missing"
    assert observed(quality=replace(counts, scope="whole_shift")).reason == "quality_scope"
    assert observed(quality=replace(counts, produced=3)).reason == "quality_mismatch"
    assert observed(states=[gap]).reason == "state_coverage"
    assert observed(states=[replace(gap, start=t)]).reason == "state_coverage"
    assert observed(planned_seconds=90).reason == "state_coverage"
    assert observed(cycles_loaded=False).reason == "cycle_coverage"
    assert observed(cycles=[replace(cycle, end=end)]).reason == "cycle_coverage"
    assert observed(cycles=[replace(cycle, duration_s=30)]).reason == "cycle_coverage"
    assert observed(cycles=[replace(cycle, produced=1)] * 2).reason == "cycle_coverage"
    assert observed(cycles=[replace(cycle, duration_s=1e300)]).reason == "cycle_coverage"


def test_tpa02_ideal_time_per_unit():
    s, sh = _shift("S02")
    c = metrics.compute(shift_input(s, sh))
    s.close()
    assert (c["ideal_cycle_s"], c["active_cavities"], c["ideal_seconds_per_unit"]) == (24, 4, 6)


def test_zero_denominators_are_undefined_not_zero():
    t0 = datetime(2026, 11, 1, 3, tzinfo=UTC)
    shift = metrics.ShiftIn(
        start=t0,
        end=t0 + timedelta(hours=1),
        planned_seconds=3600,
        ideal_cycle_s=30,
        active_cavities=2,
        target_good=0,
        states=[metrics.StateIn("X", t0, t0 + timedelta(hours=1), "STOP")],
        breaks=[],
        quality=metrics.QualityIn("whole_shift", 0, 0),
    )
    c = metrics.compute(shift)
    assert c["performance"] is None and c["quality"] is None
    assert c["oee"] == 0  # весь период известен и годных достоверно ноль
    assert c["fulfillment"] is None  # задание 0 — выполнение не определено


def test_category_minutes_keep_total():
    s, sh = _shift("S01")
    with s:
        shift = shift_input(s, sh)
    first_stop = next(st for st in shift.states if st.state == "STOP")
    cats = metrics.downtime_by_category_seconds(shift, {first_stop.record_id: "other"})
    assert cats["other"] == 1800 and cats["pending"] == 1200 and cats["total"] == 3000
    shift.breaks.append(metrics.Interval(first_stop.start, first_stop.start + timedelta(minutes=10)))
    counted = metrics.planned_stop_seconds(
        metrics.Interval(first_stop.start, first_stop.end), metrics.Interval(shift.start, shift.horizon), shift.breaks
    )
    assert counted == metrics.downtime_by_category_seconds(shift, {first_stop.record_id: "other"})["other"] == 1200


def test_legacy_invalid_duration_breaks_slowdown_series():
    """Старый цикл с непредставимой длительностью не соединяет соседние эпизоды и не ломает обзор."""
    s, sh = _shift("S01")
    with s:
        inp = shift_input(s, sh)
    inp.cycles = [
        metrics.CycleIn(1, inp.start + timedelta(seconds=40), 40, 2),
        metrics.CycleIn(2, inp.start + timedelta(seconds=60), 1e300, 2),
        metrics.CycleIn(3, inp.start + timedelta(seconds=80), 40, 2),
    ]
    episodes = metrics.slowdown_episodes(inp)
    assert [(e["start"], e["end"]) for e in episodes] == [
        (inp.start, inp.start + timedelta(seconds=40)),
        (inp.start + timedelta(seconds=40), inp.start + timedelta(seconds=80)),
    ]


def test_slowdown_comparison_requires_observed_reject_rate():
    """При нулевом выпуске ОТК доля брака неизвестна, даже если циклы наблюдались."""
    start = datetime(2026, 11, 1, tzinfo=UTC)
    end = start + timedelta(minutes=1)
    shift = metrics.ShiftIn(
        start=start,
        end=end,
        planned_seconds=60,
        ideal_cycle_s=30,
        active_cavities=1,
        target_good=2,
        states=[metrics.StateIn("run", start, end, "RUN")],
        breaks=[],
        quality=metrics.QualityIn("whole_shift", 0, 0),
        cycles=[metrics.CycleIn(1, end, 60, 1)],
    )
    with pytest.raises(ComparisonUnavailable) as error:
        without_slowdowns(shift)
    assert error.value.code == "unknown_reject_rate"


def test_missing_cycle_number_interrupts_slowdown_even_if_timestamps_touch():
    start = datetime(2026, 11, 1, tzinfo=UTC)
    shift = metrics.ShiftIn(
        start=start,
        end=start + timedelta(minutes=5),
        planned_seconds=300,
        ideal_cycle_s=30,
        active_cavities=2,
        target_good=20,
        states=[],
        breaks=[],
        quality=None,
        cycles=[
            metrics.CycleIn(no, start + timedelta(seconds=i * 40), 40, 2) for i, no in enumerate([1, 3, 4], start=1)
        ],
    )
    episodes = metrics.slowdown_episodes(shift)
    assert [(ep["first_cycle_no"], ep["last_cycle_no"]) for ep in episodes] == [(1, 1), (3, 4)]
