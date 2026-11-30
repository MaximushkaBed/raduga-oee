"""Две оценки выпуска на одних фактах, права читателя и пересечения производственных интервалов."""

from datetime import UTC, datetime, timedelta

import pytest

from app.shifts import metrics
from app.shifts.comparison import ShiftRecovery

ORG = "/api/v1/organizations/raduga-demo"


def test_manager_compares_full_shift_without_writing(as_user, capture_sql):
    client = as_user("anna")
    shifts = client.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    ids = {s["external_id"]: s["id"] for s in shifts}
    url = f"{ORG}/shifts/{ids['S01']}/plan-options"
    baseline = {"stop_percent": 0, "pace_percent": 0}
    for pct, cycle in [(50, 35), (100, 30)]:
        body = {"variants": [baseline, {"stop_percent": 0, "pace_percent": pct}]}
        with capture_sql() as sql:
            resp = client.post(url, json=body)
        resp.raise_for_status()
        assert not any(q.lstrip().startswith(("update ", "delete ", "insert ")) for q in sql)
        data = resp.json()
        first, second = data["variants"]
        assert (data["target_good"], first["good"], first["remaining_good"]) == (1500, 1368, 132)
        assert data["good_share"] == 0.95 and data["active_cavities"] == 2
        old = client.post(f"{ORG}/scenario-comparisons", json={"shift_id": ids["S01"], "target_cycle_s": cycle}).json()
        assert second["target_cycle_s"] == pytest.approx(cycle)
        assert second["good"] == pytest.approx(old["scenario"]["good"])
        assert client.post(url, json=body).json() == data
    assert second["remaining_good"] == 0 and second["good"] == 1520
    assert as_user("alexey").post(url, json=body).status_code == 404
    assert as_user("bob").post(url.replace("raduga-demo", "org-b"), json=body).status_code == 404
    refused = client.post(url.replace(ids["S01"], ids["S10"]), json=body)
    assert refused.status_code == 422 and refused.json()["error"]["code"] == "incomplete_shift"
    invalid = client.post(url, json={"variants": [baseline, {"stop_percent": 101, "pace_percent": 0}]})
    assert invalid.status_code == 422


def test_recovery_deduplicates_stops_cycles_and_excludes_breaks():
    t = datetime(2026, 1, 1, tzinfo=UTC)

    def at(seconds):
        return t + timedelta(seconds=seconds)

    # STOP 0–40, перекрывающийся STOP 10–40 и перерыв 10–20. Медленные циклы 20–60 и 40–80.
    shift = metrics.ShiftIn(
        t,
        at(80),
        70,
        20,
        1,
        4,
        [
            metrics.StateIn("a", t, at(40), "STOP"),
            metrics.StateIn("b", at(10), at(40), "STOP"),
            metrics.StateIn("r", at(40), at(80), "RUN"),
        ],
        [metrics.Interval(at(10), at(20))],
        metrics.QualityIn("whole_shift", 2, 0),
        [metrics.CycleIn(1, at(60), 40, 1), metrics.CycleIn(2, at(80), 40, 1)],
    )
    model = ShiftRecovery.from_shift(shift, {"a", "b"})
    assert model.confirmed_seconds == 30
    assert model.slow_seconds == 40
    assert model.estimate(100, 100)["good"] == pytest.approx(2 + 1.5 + 1)
    assert ShiftRecovery.from_shift(shift, set()).estimate(100, 0)["good"] == 2
