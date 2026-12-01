"""Дашборд аналитики: Pareto причин с происхождением, итоги по полным сменам, часы смены, станки, права."""

from datetime import datetime, timedelta
from math import isclose

import pytest

from app.shifts import analytics, metrics

ORG = "/api/v1/organizations/raduga-demo"
T0 = datetime(2026, 11, 1, 8, 0)


def _shift(states, breaks=()):
    return metrics.ShiftIn(
        start=T0,
        end=T0 + timedelta(hours=8),
        planned_seconds=8 * 3600,
        target_good=100,
        ideal_cycle_s=30,
        active_cavities=1,
        states=[
            metrics.StateIn(record_id=r, state=st, start=T0 + timedelta(minutes=a), end=T0 + timedelta(minutes=b))
            for r, st, a, b in states
        ],
        breaks=[metrics.Interval(T0 + timedelta(minutes=a), T0 + timedelta(minutes=b)) for a, b in breaks],
        cycles=[],
        quality=None,
    )


def test_stop_parts_take_master_then_ai_and_exclude_breaks():
    shift = _shift(
        [("r1", "STOP", 0, 30), ("r2", "STOP", 60, 80), ("r3", "STOP", 100, 110), ("run", "RUN", 30, 60)],
        breaks=[(70, 80)],
    )
    parts = analytics.stop_parts(shift, {"r1": ("failure", "master"), "r2": ("changeover", "ai")})
    by_id = {p["record_id"]: p for p in parts}
    assert (by_id["r1"]["category"], by_id["r1"]["origin"], by_id["r1"]["seconds"]) == ("failure", "master", 1800)
    # перерыв 10 минут внутри остановки — не потеря, как в OEE
    assert (by_id["r2"]["origin"], by_id["r2"]["seconds"]) == ("ai", 600)
    assert (by_id["r3"]["category"], by_id["r3"]["origin"]) == ("unreviewed", "unreviewed")


def test_pareto_keeps_master_and_ai_apart_and_sorts_by_minutes():
    parts = [
        ("s1", [{"category": "failure", "origin": "master", "seconds": 600, "record_id": "a"}]),
        ("s2", [{"category": "failure", "origin": "ai", "seconds": 1200, "record_id": "b"}]),
        ("s2", [{"category": "failure", "origin": "master", "seconds": 300, "record_id": "c"}]),
    ]
    board = analytics.pareto(parts)
    assert board["total_seconds"] == 2100
    assert [(i["origin"], i["seconds"], i["events"]) for i in board["items"]] == [("ai", 1200, 1), ("master", 900, 2)]
    assert board["items"][1]["shift_ids"] == ["s1", "s2"]
    assert isclose(board["items"][-1]["cumulative_share"], 1.0)
    assert analytics.pareto([]) == {"total_seconds": 0, "items": []}


def test_period_oee_is_weighted_by_planned_time_and_ignores_incomplete():
    calcs = [
        {"complete": True, "oee": 0.5, "planned_seconds": 3600, "good": 50, "target_good": 100},
        {"complete": True, "oee": 0.8, "planned_seconds": 3 * 3600, "good": 90, "target_good": 100},
        {"complete": False, "oee": None, "planned_seconds": 3600, "good": 10, "target_good": 100},
    ]
    assert isclose(analytics.weighted_oee(calcs), (0.5 + 0.8 * 3) / 4)
    assert isclose(analytics.fulfillment(calcs), 140 / 200)
    assert analytics.weighted_oee([calcs[2]]) is None and analytics.fulfillment([]) is None


def test_dashboard_on_training_set(as_user):
    r = as_user("anna").get(f"{ORG}/analytics/dashboard", params={"source": "training-01"})
    assert r.status_code == 200
    d = r.json()
    assert d["machines"] == ["TPA-01", "TPA-02"] and d["machine"] is None and d["hours"] == 8
    t = d["totals"]
    assert (t["shifts"], t["complete_shifts"]) == (10, 9)
    shifts = d["shifts"]
    # простой — сумма по всем сменам, как на экранах смен; «без связи» отдельно
    assert isclose(t["stop_seconds"], sum(s["stop_seconds"] for s in shifts))
    assert t["no_signal_seconds"] > 0 and isclose(t["no_signal_seconds"], sum(s["no_signal_seconds"] for s in shifts))
    # строка тепловой карты — те же секунды, что простой смены
    for s in shifts:
        assert len(s["stop_by_hour"]) == 8 and isclose(sum(s["stop_by_hour"]), s["stop_seconds"], abs_tol=1)
    s10 = next(s for s in shifts if s["shift"] == "S10")
    assert not s10["complete"] and s10["oee"] is None
    # причины: сумма Pareto = простой; «не разобрано» — пока нет решений и оценок ИИ
    assert isclose(d["pareto"]["total_seconds"], t["stop_seconds"], abs_tol=1)
    assert all(i["title"] for i in d["pareto"]["items"])
    assert {c["machine"] for c in d["machine_cards"]} == {"TPA-01", "TPA-02"}
    tpa2 = next(c for c in d["machine_cards"] if c["machine"] == "TPA-02")
    assert tpa2["shifts"] == 5 and any(f["state"] == "STOP" for f in tpa2["findings"])


def test_master_decision_moves_minutes_from_unreviewed(as_user):
    from sqlalchemy import delete

    from app.db.models.investigations import MasterDecision
    from app.db.session import session_factory

    client = as_user("sergey")
    queue = client.get(f"{ORG}/events", params={"source": "training-01", "status": "all"}).json()["data"]
    stop = next(row for row in queue if row["record_id"] == "S01-D0")
    path = f"{ORG}/events/{stop['id']}"
    created = []
    try:
        version = client.get(path).json()["version"]
        saved = client.put(path + "/decision", json={"category": "failure", "expected_version": version})
        saved.raise_for_status()
        created.append(saved.json()["decision"]["id"])
        d = client.get(f"{ORG}/analytics/dashboard", params={"source": "training-01", "machine": "TPA-01"}).json()
        assert d["machine"] == "TPA-01" and {s["machine"] for s in d["shifts"]} == {"TPA-01"}
        master = [i for i in d["pareto"]["items"] if i["origin"] == "master"]
        assert [(i["category"], i["title"]) for i in master] == [("failure", "Поломка")]
        assert stop["shift_id"] in master[0]["shift_ids"]
        # неразобранная часть простоя уменьшилась ровно на подтверждённые минуты
        t = d["totals"]
        assert isclose(t["unreviewed_stop_seconds"], t["stop_seconds"] - master[0]["seconds"], abs_tol=1)
    finally:
        with session_factory().begin() as db:
            db.execute(delete(MasterDecision).where(MasterDecision.id.in_(created)))


@pytest.mark.parametrize(
    ("user", "params", "status"),
    [
        ("dmitry", {"source": "training-01", "machine": "TPA-02"}, 404),  # чужой станок оператора не раскрывается
        ("anna", {"source": "training-01", "machine": "TPA-99"}, 404),
        ("anna", {"source": "no-such-source"}, 404),
        ("anna", {}, 422),
    ],
)
def test_access_and_validation(as_user, user, params, status):
    r = as_user(user).get(f"{ORG}/analytics/dashboard", params=params)
    assert r.status_code == status
    assert r.json()["request_id"] == r.headers["X-Request-ID"]


def test_dashboard_reads_shift_facts_once_across_visible_machines(as_user, capture_sql):
    operator, manager = as_user("dmitry"), as_user("anna")
    url = f"{ORG}/analytics/dashboard"
    with capture_sql() as five:
        own = operator.get(url, params={"source": "training-01"})
    with capture_sql() as ten:
        all_machines = manager.get(url, params={"source": "training-01"})
    own.raise_for_status()
    all_machines.raise_for_status()
    scoped, full = own.json(), all_machines.json()
    assert scoped["machines"] == ["TPA-01"]
    assert (len(scoped["shifts"]), len(full["shifts"])) == (5, 10)
    assert scoped["shifts"] == [row for row in full["shifts"] if row["machine"] == "TPA-01"]
    assert scoped["machine_cards"] == [card for card in full["machine_cards"] if card["machine"] == "TPA-01"]
    assert len(five) == len(ten)
    for table in ("state_observations", "planned_breaks", "quality_summaries"):
        assert sum(f"from {table}" in sql for sql in ten) == 1
    assert not any("from cycles" in sql for sql in ten)


def test_hour_row_excludes_breaks_like_downtime():
    shift = _shift([("r1", "STOP", 50, 80)], breaks=[(60, 70)])
    row = analytics.stop_seconds_by_hour(shift, 8)
    # 10 минут в 1-м часу и 10 во 2-м: перерыв 60–70 не простой
    assert row[:2] == [600, 600] and sum(row) == 1200


def test_fulfillment_ignores_shift_without_target():
    calcs = [
        {"complete": True, "good": 500, "target_good": 0},
        {"complete": True, "good": 900, "target_good": 1000},
    ]
    assert isclose(analytics.fulfillment(calcs), 0.9)


def test_ai_only_minutes_are_reported_apart():
    parts = [[{"origin": "ai", "seconds": 300}, {"origin": "unreviewed", "seconds": 60}]]
    calcs = [
        {
            "complete": False,
            "oee": None,
            "planned_seconds": 1,
            "good": None,
            "target_good": 1,
            "produced": 0,
            "rejected": 0,
            "stop_seconds": 360,
            "no_signal_seconds": 0,
        }
    ]
    t = analytics.totals(calcs, parts)
    assert (t["ai_stop_seconds"], t["unreviewed_stop_seconds"]) == (300, 60)


def test_unreviewed_stops_match_filtered_pareto(as_user):
    client = as_user("sergey")
    params = {"source": "training-01", "machine": "TPA-02", "include_unreviewed": "true"}
    board = client.get(f"{ORG}/analytics/dashboard", params=params).json()
    rows = board["unreviewed_stops"]
    item = next(i for i in board["pareto"]["items"] if i["origin"] == "unreviewed")
    assert len(rows) == item["events"]
    assert sum(r["planned_seconds"] for r in rows) == item["seconds"]
    assert {r["machine"] for r in rows} == {"TPA-02"}
    assert {r["shift_id"] for r in rows} == set(item["shift_ids"])
    event = next(r for r in rows if r["event_id"])
    detail = client.get(f"{ORG}/events/{event['event_id']}").json()
    assert (detail["start"], detail["shift_id"]) == (event["start"], event["shift_id"])
