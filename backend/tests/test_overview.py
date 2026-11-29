"""Экран 16: сводка руководителя по станкам за день."""

import pytest

ORG = "/api/v1/organizations/raduga-demo"


def _ov(c, date=None):
    params = {"source": "training-01"}
    if date:
        params["date"] = date
    return c.get(f"{ORG}/overview", params=params)


def _pending_via_queue(c, shift_ids):
    return sum(
        c.get(f"{ORG}/events", params={"source": "training-01", "shift": s, "status": "pending"}).json()["total"]
        for s in shift_ids
    )


def test_manager_summary_for_first_day(as_user):
    c = as_user("anna")
    o = _ov(c, "2026-11-01").json()
    t = o["totals"]
    assert (t["machines"], t["shifts"], t["below_target"], t["incomplete"]) == (2, 2, 2, 0)
    assert t["downtime_machine_seconds"] == 6000  # 100 машинных минут: 50 + 50
    assert t["products"] == ["Корпус", "Крышка"]  # разные изделия — общей суммы деталей нет
    s01, s02 = o["machines"]
    assert (s01["machine"], s01["product"], s01["shift"], s01["good"], s01["target_good"]) == (
        "TPA-01",
        "Корпус",
        "S01",
        1368,
        1500,
    )
    assert s01["fulfillment"] == pytest.approx(0.912) and s01["oee"] == pytest.approx(0.76)
    assert (s02["machine"], s02["shift"], s02["good"], s02["target_good"]) == ("TPA-02", "S02", 3535, 3650)
    assert s02["fulfillment"] == pytest.approx(3535 / 3650) and s02["oee"] == pytest.approx(0.7855555555)
    att = o["attention"][0]
    assert (
        att["title"] == "TPA-01: ниже выполнение задания"
        and att["shift"] == "S01"
        and "остановки и замедления" in att["text"]
    )
    assert o["pending_events"]["count"] == _pending_via_queue(c, [s01["shift_id"], s02["shift_id"]])
    assert o["permissions"]["decide"] is False  # руководитель не подтверждает причины


def test_pending_count_follows_decisions(as_user):
    anna, master = as_user("anna"), as_user("sergey")
    before = _ov(anna, "2026-11-01").json()
    s02 = before["machines"][1]
    events = master.get(
        f"{ORG}/events", params={"source": "training-01", "shift": s02["shift_id"], "status": "pending"}
    ).json()["data"]
    assert events, "у S02 должны быть неподтверждённые остановки"
    e = events[0]
    v = master.get(f"{ORG}/events/{e['id']}").json()["version"]
    assert (
        master.put(
            f"{ORG}/events/{e['id']}/decision", json={"category": "changeover", "expected_version": v}
        ).status_code
        == 200
    )
    after = _ov(anna, "2026-11-01").json()
    assert after["pending_events"]["count"] == before["pending_events"]["count"] - 1
    assert after["totals"]["downtime_machine_seconds"] == 6000  # решение не меняет простой


def test_incomplete_shift_is_separate(as_user):
    c = as_user("anna")
    o = _ov(c, "2026-11-05").json()
    t = o["totals"]
    assert (t["shifts"], t["below_target"], t["incomplete"]) == (2, 1, 1)  # S09 ниже задания, S10 неполная
    s10 = next(r for r in o["machines"] if r["shift"] == "S10")
    assert s10["oee"] is None and s10["fulfillment"] is None and s10["no_signal_seconds"] == 6000
    inc = next(a for a in o["attention"] if a["kind"] == "incomplete")
    assert inc["machine"] == "TPA-02" and "100 мин" in inc["text"]


def test_default_date_is_latest_and_unknown_date_404(as_user):
    c = as_user("anna")
    o = _ov(c).json()
    assert (
        o["context"]["date"] == "2026-11-05"
        and o["context"]["dates"][0] == "2026-11-01"
        and len(o["context"]["dates"]) == 5
    )
    assert _ov(c, "2026-12-31").status_code == 404


def test_scope_and_roles(as_user):
    op = as_user("dmitry")
    o = _ov(op, "2026-11-01").json()
    assert [r["machine"] for r in o["machines"]] == ["TPA-01"] and o["totals"]["machines"] == 1
    assert {s["machine"] for s in o["all_shifts"]} == {"TPA-01"}  # чужие станки не видны даже в списке для сравнения
    assert o["totals"]["downtime_machine_seconds"] == 3000
    assert _ov(as_user("alexey")).status_code == 403
