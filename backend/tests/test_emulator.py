"""Эмулятор ТПА: события приходят по мере виртуального времени, будущее не видно, итог = S01 (acceptance S01–S06)."""

from datetime import timedelta

import pytest
from sqlalchemy import func, select

from app.db import session as dbmod
from app.db.models.simulation import SimulationRun
from app.db.models.sources import RawRecord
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
    _advance_to(run["id"], "10:00")
    r = c.get(f"{ORG}/runs/{run['id']}").json()
    a = c.get(f"{ORG}/shifts/{r['replay_shift_id']}/analysis").json()
    assert a["status"] == "open" and a["context"]["source"] == r["source"]["slug"]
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


def test_stop_appears_when_it_ends_and_final_equals_s01(as_user):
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

    _advance_to(run["id"])
    r = c.get(f"{ORG}/runs/{run['id']}").json()
    assert r["status"] == "completed" and r["events_delivered"] == r["events_total"]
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
