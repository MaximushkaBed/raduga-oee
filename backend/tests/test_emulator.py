"""Эмулятор ТПА: события приходят по мере виртуального времени, будущее не видно, итог = S01 (acceptance S01–S06)."""

from datetime import timedelta

import pytest
from sqlalchemy import func, select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.simulation import SimulationRun
from app.db.models.sources import DataSource, RawRecord
from app.simulation import emulator

ORG = "/api/v1/organizations/raduga-demo"


def _s01_id(c):
    return next(
        s for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if s["external_id"] == "S01"
    )["id"]


def _start(c, speed=600):
    r = c.post(f"{ORG}/runs", json={"template_shift_id": _s01_id(c), "speed": speed})
    assert r.status_code == 201, r.text
    return r.json()


def _advance_to(run_id, hhmm: str | None = None, step_minutes: int | None = None):
    """Детерминированно двигает часы прогона (как фоновый движок, но без реального времени)."""
    s = dbmod.session_factory()()
    run = s.get(SimulationRun, run_id)
    if hhmm is None:
        target = run.virtual_end
    else:
        h, mi = map(int, hhmm.split(":"))
        target = run.virtual_start.replace(hour=h - 5, minute=mi, second=0)  # 08:00 +05 = 03:00 UTC
    if step_minutes:
        t = run.virtual_now
        while t < target:
            t = min(t + timedelta(minutes=step_minutes), target)
            emulator.advance(s, run, t)
            s.commit()
    else:
        emulator.advance(s, run, target)
        s.commit()
    s.close()


def test_events_arrive_in_order_without_future(as_user):
    c = as_user("sergey")
    run = _start(c)
    assert run["status"] == "running" and run["events_delivered"] >= 2  # задание и график перерыва известны сразу
    _advance_to(run["id"], "08:50")
    running_card = c.get(f"{ORG}/shifts/{run['replay_shift_id']}/episodes/1").json()
    assert running_card["window"]["end"] == "2026-11-01T08:50:00+05:00"
    assert running_card["window_cycles"][-1]["end"] <= running_card["window"]["end"]
    _advance_to(run["id"], "10:00")
    r = c.get(f"{ORG}/runs/{run['id']}").json()
    a = c.get(f"{ORG}/shifts/{r['replay_shift_id']}/analysis").json()
    assert a["status"] == "open" and a["context"]["source"] == r["source"]["slug"]
    listed = c.get(f"{ORG}/shifts", params={"source": r["source"]["slug"]}).json()["data"]
    row = next(s for s in listed if s["id"] == r["replay_shift_id"])
    for key in ("open", "incomplete_reasons", "good", "oee", "fulfillment", "no_signal_seconds"):
        assert row[key] == a["metrics"][key]
    params = {"source": r["source"]["slug"]}
    dashboard = c.get(f"{ORG}/analytics/dashboard", params=params)
    dashboard.raise_for_status()
    (entry,) = dashboard.json()["shifts"]
    assert entry["open"] and entry["oee"] is None and entry["stop_seconds"] == 20 * 60
    assert sum(entry["stop_by_hour"]) == entry["stop_seconds"]
    outlook = c.get(f"{ORG}/outlook", params=params)
    outlook.raise_for_status()
    assert outlook.json()["machines"][0]["history"] == []
    shifts_url = f"{ORG}/shifts/{r['replay_shift_id']}"
    episodes = c.get(shifts_url + "/episodes").json()["data"]
    assert len(episodes) == len(a["episodes"]) == 1
    assert episodes[0] == c.get(shifts_url + "/episodes/1").json()["episode"]
    assert episodes[0] == {key: value for key, value in a["episodes"][0].items() if key != "evidence_ids"}
    live = a["metrics"]["live"]
    # 08:00–10:00: 100 мин работы, 20 мин идущей остановки
    assert live["planned_elapsed_seconds"] == 7200
    assert live["availability"] == pytest.approx(6000 / 7200)
    assert live["current_state"] == "STOP"
    assert a["metrics"]["oee"] is None and a["metrics"]["quality"] is None  # брак станет известен в конце смены
    assert a["events"] == []  # остановка ещё не закончилась — разбирать нечего
    stop = a["states"][-1]
    assert stop["open"] and stop["end"].startswith("2026-11-01T10:00")  # будущий конец 10:10 не раскрыт
    assert max(cy["end"] for cy in a["cycles"]) <= "2026-11-01T10:00:00+05:00"
    assert "messages" in r["counts"] and "notes" not in r["counts"]  # заметка 09:41–10:10 публикуется в конце интервала


def test_analysis_cycles_stay_within_clock_when_replay_advances(as_user, monkeypatch):
    from app.shifts import queries

    client = as_user("sergey")
    run = _start(client)
    _advance_to(run["id"], "08:50")
    source_clock = queries.source_clock

    def advance_after_clock(db, source_id):
        observed = source_clock(db, source_id)
        _advance_to(run["id"], "09:00")
        return observed

    monkeypatch.setattr(queries, "source_clock", advance_after_clock)
    response = client.get(f"{ORG}/shifts/{run['replay_shift_id']}/analysis")
    response.raise_for_status()
    result = response.json()
    horizon = result["metrics"]["live"]["as_of"]
    assert horizon == "2026-11-01T08:50:00+05:00"
    assert max(c["end"] for c in result["cycles"]) <= horizon


def test_stop_appears_when_it_ends_and_final_equals_s01(as_user, monkeypatch):
    c = as_user("sergey")
    run = _start(c)
    _advance_to(run["id"], "10:11")
    r = c.get(f"{ORG}/runs/{run['id']}").json()
    events = c.get(f"{ORG}/events", params={"source": r["source"]["slug"], "shift": r["replay_shift_id"]}).json()[
        "data"
    ]
    assert [e["record_id"] for e in events] == ["S01-D0"]
    detail = c.get(f"{ORG}/events/{events[0]['id']}").json()
    assert [x["record_id"] for x in detail["evidence"]] == ["S01-A0", "S01-N0"]

    # Перезапущенный исполнитель восстанавливает расписание из CSV и продолжает с курсора в БД.
    monkeypatch.setattr(emulator, "_cache", {})
    _advance_to(run["id"])
    r = c.get(f"{ORG}/runs/{run['id']}").json()
    assert r["status"] == "completed" and r["events_delivered"] == r["events_total"]
    assert r["comparison"]["first_stop_difference"] is None
    assert r["comparison"]["identical"] and r["comparison"]["stop_events"] == {"replay": 2, "template": 2}
    a = c.get(f"{ORG}/shifts/{r['replay_shift_id']}/analysis").json()
    assert a["status"] == "completed" and a["metrics"]["oee"] == pytest.approx(0.76) and a["metrics"]["good"] == 1368


def test_same_result_regardless_of_tick_size(as_user):
    c = as_user("sergey")
    one = _start(c, speed=5000)
    many = _start(c, speed=1)
    _advance_to(one["id"])
    _advance_to(many["id"], step_minutes=7)
    s = dbmod.session_factory()()
    counts = []
    for rid in (one["id"], many["id"]):
        run = s.get(SimulationRun, rid)
        counts.append(s.scalar(select(func.count()).select_from(RawRecord).where(RawRecord.source_id == run.source_id)))
        assert run.status == "completed"
    s.close()
    assert counts[0] == counts[1]


def test_commands_and_permissions(as_user):
    c = as_user("sergey")
    run = _start(c)
    url = f"{ORG}/runs/{run['id']}/commands"
    assert c.post(url, json={"action": "pause"}).json()["status"] == "paused"
    assert c.post(url, json={"action": "resume"}).json()["status"] == "running"
    assert c.post(url, json={"action": "speed", "speed": 5000}).json()["speed"] == 5000
    assert c.post(url, json={"action": "speed", "speed": 7}).status_code == 422
    done = c.post(url, json={"action": "finish"}).json()
    assert done["status"] == "completed"
    assert c.post(url, json={"action": "resume"}).status_code == 409
    # чужой прогон: руководитель видит, но не управляет; оператор не может запускать
    anna = as_user("anna")
    assert anna.get(f"{ORG}/runs/{run['id']}").status_code == 200
    assert anna.post(url, json={"action": "pause"}).status_code == 403
    op = as_user("dmitry")
    assert op.post(f"{ORG}/runs", json={"template_shift_id": _s01_id(c), "speed": 600}).status_code == 403


def test_stream_endpoint_rejects_conflicting_event(as_user):
    c = as_user("sergey")
    row = {
        "machine_id": "TPA-02",
        "shift_id": "L1",
        "product": "Крышка",
        "start": "2026-11-10T08:00:00+05:00",
        "end": "2026-11-10T16:00:00+05:00",
        "planned_seconds": "27000",
        "ideal_cycle_s": "24",
        "active_cavities": "4",
        "target_good": "3650",
    }
    url = f"{ORG}/streams/stream-01/events"
    ok = c.post(
        url,
        json={
            "events": [
                {"type": "shift", "row": row},
                {
                    "type": "state_change",
                    "row": {
                        "machine_id": "TPA-02",
                        "shift_id": "L1",
                        "record_id": "L1-R0",
                        "start": "2026-11-10T08:00:00+05:00",
                        "state": "RUN",
                    },
                },
            ]
        },
    )
    assert ok.status_code == 200 and ok.json()["accepted"] == 2
    again = c.post(url, json={"events": [{"type": "shift", "row": row}]})
    assert again.json() == {"accepted": 0, "duplicate": 1}
    bad = c.post(url, json={"events": [{"type": "shift", "row": {**row, "target_good": "1"}}]})
    assert bad.status_code == 422 and bad.json()["error"]["details"]["code"] == "conflict_existing_key"
    assert c.post(f"{ORG}/streams/training-01/events", json={"events": []}).status_code == 409


def test_pause_arriving_on_final_tick_preserves_completed(as_user):
    c = as_user("sergey")
    run_id = _start(c)["id"]
    with dbmod.session_factory()() as db:
        run = db.get(SimulationRun, run_id)
        emulator.advance(db, run, run.virtual_end - timedelta(seconds=1))
        run.last_wall -= timedelta(seconds=5)
        db.commit()

    result = c.post(f"{ORG}/runs/{run_id}/commands", json={"action": "pause"}).json()
    assert result["finished_at"] and result["status"] == "completed"
    assert result["events_delivered"] == result["events_total"]


def test_replay_preserves_gaps_and_raw_identifiers(as_user):
    c = as_user("sergey")
    with dbmod.session_factory()() as db:
        org = db.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        db.add(DataSource(organization_id=org.id, slug="gaps-test", kind="import", title="Пробелы ленты"))
        db.commit()
    files = {
        "shifts.csv": (
            "machine_id,shift_id,product,start,end,planned_seconds,ideal_cycle_s,active_cavities,target_good\n"
            " TPA-01 ,\u00a0G\u202f,Деталь,2020-11-11T08:00:00+05:00,2020-11-11T09:00:00+05:00,3600,30,2,10\n"
        ),
        "cycles.csv": "machine_id,shift_id,cycle_no,end,duration_s,produced\n TPA-01 ,\u00a0G\u202f,1,2020-11-11T08:40:00+05:00,30,2\n",
        "quality.csv": "machine_id,shift_id,scope,produced,rejected\n TPA-01 ,\u00a0G\u202f,whole_shift,2,0\n",
        "states.csv": (
            "machine_id,shift_id,record_id,start,end,state\n"
            " TPA-01 ,\u00a0G\u202f,D1,2020-11-11T08:00:00+05:00,2020-11-11T08:10:00+05:00,STOP\n"
            " TPA-01 ,\u00a0G\u202f,R1,2020-11-11T08:20:00+05:00,2020-11-11T08:55:00+05:00,RUN\n"
        ),
    }
    batch = c.post(
        f"{ORG}/imports/preview",
        data={"source": "gaps-test"},
        files=[("files", (name, contents.encode(), "text/csv")) for name, contents in files.items()],
    ).json()
    assert batch["report"]["can_commit"], batch["report"]
    c.post(f"{ORG}/imports/{batch['batch_id']}/commit").raise_for_status()
    template = c.get(f"{ORG}/shifts", params={"source": "gaps-test"}).json()["data"][0]
    response = c.post(f"{ORG}/runs", json={"template_shift_id": template["id"]})
    response.raise_for_status()
    run = response.json()
    _advance_to(run["id"])
    result = c.get(f"{ORG}/runs/{run['id']}").json()
    assert result["comparison"]["identical"]
    actual = c.get(f"{ORG}/shifts/{result['replay_shift_id']}/analysis").json()
    assert actual["metrics"]["run_seconds"] == 2100
    assert actual["metrics"]["stop_seconds"] == 600
    assert "state_data_missing" in actual["metrics"]["incomplete_reasons"]


def test_replay_requires_csv_template(as_user):
    c = as_user("sergey")
    run = _start(c)
    response = c.post(f"{ORG}/runs", json={"template_shift_id": run["replay_shift_id"]})
    assert response.status_code == 422 and response.json()["error"]["code"] == "template_without_source_rows"


def test_replay_comparison_detects_changed_and_missing_stop(as_user):
    from app.db.models.shifts import StopEvent

    client = as_user("sergey")
    run = _start(client)
    _advance_to(run["id"])
    url = f"{ORG}/runs/{run['id']}"
    shift_id = run["replay_shift_id"]
    with dbmod.session_factory().begin() as db:
        stop = db.scalars(select(StopEvent).where(StopEvent.shift_id == shift_id).order_by(StopEvent.start)).first()
        record_id, stop_id = stop.state_record_id, stop.id
        stop.end -= timedelta(minutes=1)
    comparison = client.get(url).json()["comparison"]
    assert comparison["stop_events"] == {"replay": 2, "template": 2}
    assert comparison["keys"]["oee"] == {"replay": 0.76, "template": 0.76}
    assert not comparison["identical"]
    mismatch = comparison["first_stop_difference"]
    assert mismatch["record_id"] == record_id
    assert mismatch["replay"]["end"].endswith("10:09:00+05:00")
    assert mismatch["template"]["end"].endswith("10:10:00+05:00")
    with dbmod.session_factory().begin() as db:
        db.delete(db.get(StopEvent, stop_id))
    comparison = client.get(url).json()["comparison"]
    assert comparison["stop_events"] == {"replay": 1, "template": 2}
    assert not comparison["identical"]
    assert comparison["first_stop_difference"] == {**mismatch, "replay": None}


@pytest.mark.parametrize("engine_version", [emulator.ENGINE_VERSION, emulator.LEGACY_ENGINE_VERSION])
def test_template_query_returns_only_s01_source_rows(as_user, engine_version):
    from sqlalchemy import event

    from app.db.models.shifts import Shift

    template_id = _s01_id(as_user("sergey"))
    row_counts = []

    def count_source_rows(conn, cursor, statement, parameters, context, many):
        if "FROM raw_records" in statement:
            row_counts.append(cursor.rowcount)

    with dbmod.session_factory()() as db:
        template = db.get(Shift, template_id)
        connection = db.connection()
        event.listen(connection, "after_cursor_execute", count_source_rows)
        try:
            events = emulator.template_events(db, template, engine_version=engine_version)
        finally:
            event.remove(connection, "after_cursor_execute", count_source_rows)
    # Для S01 конец смены — единственное событие, которого нет отдельной строкой в CSV.
    assert len(events) == 735
    assert row_counts == [len(events) - 1]
