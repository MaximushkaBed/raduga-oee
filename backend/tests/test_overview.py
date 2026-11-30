"""Экран 16: сводка руководителя по станкам за день."""

import pytest

from app.db import session as dbmod
from app.db.crud.decisions import latest_decisions
from app.db.models.investigations import MasterDecision
from app.investigations.evidence import records_hash
from app.investigations.review import requires_review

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


def _stops_via_queue(c, shift_id):
    params = {"source": "training-01", "shift": shift_id, "status": "all"}
    return c.get(f"{ORG}/events", params=params).json()["total"]


def test_shift_list_matches_analysis_without_loading_cycles(as_user, capture_sql):
    client = as_user("anna")
    with capture_sql() as statements:
        response = client.get(f"{ORG}/shifts", params={"source": "training-01"})
        response.raise_for_status()
    shifts = {row["external_id"]: row for row in response.json()["data"]}
    fields = (
        "good",
        "target_good",
        "oee",
        "fulfillment",
        "complete",
        "open",
        "incomplete_reasons",
        "no_signal_seconds",
    )
    for name in ("S01", "S10"):
        row = shifts[name]
        detail = client.get(f"{ORG}/shifts/{row['id']}/analysis")
        detail.raise_for_status()
        analysis = detail.json()
        assert analysis["cycles"]
        assert {key: row[key] for key in fields} == {key: analysis["metrics"][key] for key in fields}
    cycle_queries = sum("from cycles" in sql for sql in statements)
    assert cycle_queries == 0


def test_overview_reads_decisions_of_the_day_in_one_select(as_user, capture_sql):
    c = as_user("anna")
    with capture_sql() as statements:
        r = _ov(c, "2026-11-01")
    assert r.status_code == 200
    decisions_sql = [s for s in statements if "master_decisions" in s]
    stops_sql = [
        s for s in statements if "stop_events" in s and "master_notes" not in s and "controller_messages" not in s
    ]
    # Обе смены дня — один SELECT с остановками и последними решениями, без запросов по сменам.
    assert len(decisions_sql) == 1 and decisions_sql == stops_sql
    assert decisions_sql[0].lstrip().startswith("select")

    o = r.json()
    rows = o["machines"]
    assert [(m["machine"], m["shift"]) for m in rows] == [("TPA-01", "S01"), ("TPA-02", "S02")]
    for m in rows:
        assert m["stops"] == _stops_via_queue(c, m["shift_id"]) > 0
        assert m["pending_events"] == _pending_via_queue(c, [m["shift_id"]])
    assert o["pending_events"]["count"] == sum(m["pending_events"] for m in rows)
    assert o["totals"]["shifts"] == 2 and o["totals"]["downtime_machine_seconds"] == 6000


def test_latest_decisions_without_shifts_skips_db(capture_sql):
    db = dbmod.session_factory()()
    try:
        with capture_sql() as statements:
            assert latest_decisions(db, []) == []
        assert statements == []
    finally:
        db.close()


def test_needs_review_keeps_legacy_decisions_without_hash():
    records = [{"record_id": "M1", "text": "Проверка"}]
    assert requires_review(None, False, records)
    legacy = MasterDecision(evidence_hash=None)
    assert not requires_review(legacy, False, records)
    assert requires_review(legacy, True, records)
    assert not requires_review(MasterDecision(evidence_hash=records_hash(records)), False, records)
    assert requires_review(MasterDecision(evidence_hash="stale"), False, records)


@pytest.mark.parametrize("user", ["anna", "dmitry"])
def test_day_queue_matches_visible_shifts_in_overview(as_user, user):
    """Переход из сводки сохраняет дату, источник и область пользователя."""
    client = as_user(user)
    summary = _ov(client, "2026-11-01").json()
    params = {"date": "2026-11-01", "source": "training-01", "status": "pending"}
    queue = client.get(f"{ORG}/events", params=params).json()
    assert queue["total"] == summary["pending_events"]["count"]
    visible = {s["shift_id"]: s["pending_events"] for s in summary["machines"]}
    assert {row["shift_id"] for row in queue["data"]} == {key for key, count in visible.items() if count}
    assert summary["pending_events"]["filters"] == params
    empty = client.get(f"{ORG}/events", params={**params, "date": "2026-10-30"})
    assert empty.json() == {"data": [], "total": 0}


def test_row_timeline_for_shift_micro_chart(as_user):
    """Лента состояний строки — для мини-графика на схеме участка: по времени, в границах смены."""
    o = _ov(as_user("anna"), "2026-11-01").json()
    s01 = next(r for r in o["machines"] if r["shift"] == "S01")
    states = [t["state"] for t in s01["timeline"]]
    assert states == ["RUN", "STOP", "RUN", "BREAK", "RUN", "STOP", "RUN"]
    assert s01["timeline"][0]["start"] == s01["start"] and s01["timeline"][-1]["end"] == s01["end"]
    assert all(a["end"] == b["start"] for a, b in zip(s01["timeline"], s01["timeline"][1:], strict=False))
    s10 = next(r for r in _ov(as_user("anna"), "2026-11-05").json()["machines"] if r["shift"] == "S10")
    assert "NO_SIGNAL" in {t["state"] for t in s10["timeline"]}


def test_review_counts_are_batched_across_shifts(as_user, capture_sql):
    from sqlalchemy import delete

    master = as_user("sergey")
    day = "2026-11-01"
    listed = master.get(f"{ORG}/events", params={"source": "training-01", "date": day, "status": "all"})
    listed.raise_for_status()
    stops = {row["shift_id"]: row for row in listed.json()["data"]}
    assert len(stops) == 2
    created = []
    try:
        for stop in stops.values():
            path = f"{ORG}/events/{stop['id']}"
            version = master.get(path).json()["version"]
            accepted = master.put(path + "/decision", json={"category": "other", "expected_version": version})
            accepted.raise_for_status()
            created.append(accepted.json()["decision"]["id"])

        expected = {shift: _pending_via_queue(master, [shift]) for shift in stops}
        with capture_sql() as overview_sql:
            summary = _ov(master, day)
            summary.raise_for_status()
        with capture_sql() as shifts_sql:
            shifts = master.get(f"{ORG}/shifts", params={"source": "training-01"})
            shifts.raise_for_status()

        assert {row["shift_id"]: row["pending_events"] for row in summary.json()["machines"]} == expected
        assert {row["id"]: row["pending_events"] for row in shifts.json()["data"] if row["id"] in stops} == expected
        tables = ("master_decisions", "human_proposals", "controller_messages", "master_notes")
        for statements in (overview_sql, shifts_sql):
            assert {table: sum(table in sql for sql in statements) for table in tables} == dict.fromkeys(tables, 1)
    finally:
        with dbmod.session_factory().begin() as db:
            db.execute(delete(MasterDecision).where(MasterDecision.id.in_(created)))
