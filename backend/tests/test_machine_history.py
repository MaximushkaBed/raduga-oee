"""История станка: наложение смен, разбивка по часам смены, находки и ответ API на учебном наборе."""

from math import isclose

import pytest

from app.shifts import history

ORG = "/api/v1/organizations/raduga-demo"
H = history.HOUR


def _part(state, a_h, b_h):
    return {"state": state, "from_s": a_h * H, "to_s": b_h * H}


def test_interval_on_hour_border_is_split_between_hours():
    parts = [_part("STOP", 1.5, 2.25), _part("RUN", 0, 1.5)]
    assert history.seconds_by_hour(parts, 4, "STOP") == [0, 0.5 * H, 0.25 * H, 0]


def test_finding_needs_concentration_and_repeat():
    # без связи на 5-м часу в трёх сменах из четырёх — закономерность
    timelines = [[_part("NO_SIGNAL", 4.2, 4.8)], [_part("NO_SIGNAL", 4.0, 4.5)], [_part("NO_SIGNAL", 4.5, 5.2)], []]
    [f] = history.findings(timelines, 8, ["a", "b", "c", "d"])
    assert f["shift_ids"] == ["a", "b", "c"]
    assert (f["state"], f["from_hour"], f["to_hour"]) == ("NO_SIGNAL", 5, 6)
    assert isclose(f["share"], 1.0) and (f["shifts_in_window"], f["shifts_with_state"], f["shifts_total"]) == (3, 3, 4)
    # одна смена — не закономерность; размазанные по смене остановки — тоже нет
    assert history.findings([[_part("STOP", 4, 5)], []], 8, ["a", "b"]) == []
    spread = [[_part("STOP", h, h + 0.1)] for h in range(8)]
    assert history.findings(spread, 8, [str(i) for i in range(8)]) == []


def test_cycle_profile_is_median_and_keeps_gaps():
    assert history.cycle_profile([[30, None, 33], [32, None, 39], [31, 40, None]]) == [31, 40, 36]
    assert history.cycle_profile([]) == []


def test_machine_history_on_training_set(as_user):
    r = as_user("anna").get(f"{ORG}/machines/TPA-02/history", params={"source": "training-01"})
    assert r.status_code == 200
    h = r.json()
    assert h["machine"] == "TPA-02" and h["machines"] == ["TPA-01", "TPA-02"] and h["hours"] == 8
    shifts = h["shifts"]
    stop = next(f for f in h["findings"] if f["state"] == "STOP")
    assert (stop["from_hour"], stop["to_hour"], round(100 * stop["share"])) == (6, 7, 63)
    assert stop["shift_ids"] == [s["shift_id"] for s in shifts]
    # по порядку начала смены
    assert [s["start"] for s in shifts] == sorted(s["start"] for s in shifts)
    assert len(shifts) == 5 and all(s["timeline"][0]["from_s"] == 0 for s in shifts)
    # лента и ячейки цикла укладываются в смену
    assert all(s["timeline"][-1]["to_s"] <= 8 * H for s in shifts)
    assert all(len(s["cycle_bins"]) == 8 * 60 // h["cycle_bin_minutes"] for s in shifts)
    s10 = next(s for s in shifts if s["shift"] == "S10")
    assert not s10["complete"] and any(p["state"] == "NO_SIGNAL" for p in s10["timeline"])
    assert sum(row["no_signal_seconds"] for row in h["by_hour"]) == s10["no_signal_seconds"]
    assert len(h["cycle_profile"]) == len(shifts[0]["cycle_bins"])


@pytest.mark.parametrize(
    ("user", "machine", "params", "status"),
    [
        ("dmitry", "TPA-02", {"source": "training-01"}, 404),  # оператор TPA-01: чужой станок не раскрывается
        ("anna", "TPA-99", {"source": "training-01"}, 404),
        ("anna", "TPA-01", {"source": "no-such-source"}, 404),
        ("anna", "TPA-01", {}, 422),
    ],
)
def test_access_and_validation(as_user, user, machine, params, status):
    r = as_user(user).get(f"{ORG}/machines/{machine}/history", params=params)
    assert r.status_code == status
    assert r.json()["request_id"] == r.headers["X-Request-ID"]


def test_operator_sees_own_machine(as_user):
    h = as_user("dmitry").get(f"{ORG}/machines/TPA-01/history", params={"source": "training-01"}).json()
    assert h["machine"] == "TPA-01" and h["machines"] == ["TPA-01"]


def test_machine_stop_causes_match_confirmed_shift_reports(as_user):
    """Смена категории переносит случай, а две остановки в разных сменах дают ссылки на обе смены."""
    from sqlalchemy import delete

    from app.db.models.investigations import MasterDecision
    from app.db.session import session_factory

    client = as_user("sergey")
    source = {"source": "training-01"}
    queue = client.get(f"{ORG}/events", params={**source, "status": "all"}).json()["data"]
    stops = {row["record_id"]: row for row in queue}
    created = []

    def confirm(stop, category):
        path = f"{ORG}/events/{stop['id']}"
        version = client.get(path).json()["version"]
        saved = client.put(path + "/decision", json={"category": category, "expected_version": version})
        saved.raise_for_status()
        created.append(saved.json()["decision"]["id"])

    try:
        confirm(stops["S01-D0"], "other")
        confirm(stops["S01-D0"], "failure")
        confirm(stops["S03-D0"], "failure")
        response = client.get(f"{ORG}/machines/TPA-01/history", params=source)
        response.raise_for_status()
        history = response.json()
        expected = {}
        pending = 0
        for shift in history["shifts"]:
            shift_id = shift["shift_id"]
            report = client.get(f"{ORG}/shifts/{shift_id}/analysis").json()["accounting"]
            pending += report["pending_events"]
            for category, count in report["confirmed_counts"].items():
                totals = expected.setdefault(category, {"event_count": 0, "planned_stop_seconds": 0, "shift_ids": []})
                totals["event_count"] += count
                totals["planned_stop_seconds"] += report["downtime_by_category_seconds"][category]
                totals["shift_ids"].append(shift_id)
        assert {stops[key]["shift_id"] for key in ("S01-D0", "S03-D0")} <= set(expected["failure"]["shift_ids"])
        assert history["stop_causes"] == {"by_category": expected, "pending_events": pending}
    finally:
        with session_factory().begin() as db:
            db.execute(delete(MasterDecision).where(MasterDecision.id.in_(created)))
