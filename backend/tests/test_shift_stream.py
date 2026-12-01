"""Доставка изменений в обзор смены, карточку остановки и экран прогона через SSE."""

import json
import socket
from datetime import timedelta
from threading import Thread
from uuid import uuid4

import httpx
import pytest
import uvicorn
from test_live_ingestion import STREAM, event, start

from app.db.types import utcnow
from app.simulation.runner import SimulationRunner

ORG = "/api/v1/organizations/raduga-demo"


@pytest.fixture
def live_server(app_):
    """Открывает поток на свободном локальном порту и останавливает API после проверки."""
    # TestClient буферизует тело до завершения ответа. TCP позволяет читать события до закрытия подписки.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        base = f"http://127.0.0.1:{sock.getsockname()[1]}"
        server = uvicorn.Server(uvicorn.Config(app_, log_config=None, lifespan="off"))
        thread = Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            yield base
        finally:
            server.should_exit = True
            thread.join(timeout=15)
            assert not thread.is_alive()


def test_shift_subscription(as_user, live_server):
    publisher = as_user("sergey")
    viewer = as_user("sergey")
    external = uuid4().hex
    row = {"machine_id": "TPA-02", "shift_id": external}

    def publish(*events):
        return publisher.post(f"{ORG}/streams/stream-01/events", json={"events": events})

    opening = {
        "type": "shift",
        "row": dict(
            row,
            product="Тест",
            start="2026-11-10T08:00:00+05:00",
            end="2026-11-10T16:00:00+05:00",
            planned_seconds=28800,
            ideal_cycle_s=24,
            active_cavities=4,
            target_good=3600,
        ),
    }
    publish(opening).raise_for_status()
    shifts = publisher.get(f"{ORG}/shifts", params={"source": "stream-01"}).json()["data"]
    shift_id = next(s["id"] for s in shifts if s["external_id"] == external)
    url = f"{ORG}/stream?shift_id={shift_id}"
    with httpx.Client(base_url=live_server, cookies=dict(viewer.cookies), timeout=12) as client:
        limited = as_user("dmitry")
        with (
            httpx.Client(base_url=live_server, cookies=dict(limited.cookies)) as operator,
            operator.stream("GET", url) as denied,
        ):
            assert denied.status_code == 404
        with client.stream("GET", url.replace("raduga-demo", "absent-org")) as denied:
            assert denied.status_code == 404
        with client.stream("GET", url) as connection:
            connection.raise_for_status()
            assert connection.headers["content-type"].startswith("text/event-stream")
            lines = connection.iter_lines()
            assert next_frame(lines) == (1, "snapshot", f"{ORG}/shifts/{shift_id}/analysis")
            cycle = {
                "type": "cycle",
                "row": dict(row, cycle_no=1, end="2026-11-10T08:01:00+05:00", duration_s=24, produced=4),
            }
            assert publish(cycle, {"type": "unknown", "row": row}).status_code == 422
            publish(dict(opening, row=dict(opening["row"], shift_id=uuid4().hex))).raise_for_status()
            publish(cycle, cycle).raise_for_status()
            publish(cycle).raise_for_status()
            version, kind, href = next_frame(lines)
            assert (version, kind) == (2, "telemetry.changed")
            assert [c["produced"] for c in client.get(href).json()["cycles"]] == [4]
        # При восстановлении даже с прежним курсором клиент получает свежую ссылку на снимок.
        with client.stream("GET", url, headers={"Last-Event-ID": "1"}) as connection:
            lines = connection.iter_lines()
            assert next_frame(lines) == (2, "snapshot", href)
            viewer.post("/api/v1/auth/logout").raise_for_status()
            assert list(lines) == []
        with client.stream("GET", url) as denied:
            assert denied.status_code == 401


def next_frame(lines):
    """Пропускает heartbeat-комментарии и читает одно законченное событие SSE."""
    fields = {}
    for line in lines:
        if line and not line.startswith(":"):
            key, value = line.split(": ", 1)
            fields[key] = value
        elif not line and "data" in fields:
            return int(fields["id"]), fields["event"], json.loads(fields["data"])["href"]
    raise AssertionError("Соединение закрылось до доставки события")


@pytest.mark.parametrize("outcome", ["insufficient_evidence", "error"])
def test_finished_assessment_updates_its_event_card(as_user, live_server, assessment_worker, fake_model, outcome):
    if outcome == "insufficient_evidence":
        fake_model(
            {
                "status": outcome,
                "category": "none",
                "evidence_ids": [],
                "conflict": False,
                "explanation": "Свидетельств недостаточно.",
            }
        )
    owner = as_user("sergey")
    events = owner.get(f"{ORG}/events", params={"source": "training-01"}).json()["data"]
    event = next(e for e in events if e["machine"] == "TPA-02")
    event_id = event["id"]
    scope = {"queue_source": "training-01", "queue_shift": event["shift_id"]}
    url = f"{ORG}/stream?event_id={event_id}"
    href = f"{ORG}/events/{event_id}"
    with httpx.Client(base_url=live_server, cookies=dict(as_user("dmitry").cookies)) as limited:
        with limited.stream("GET", url) as connection:
            assert connection.status_code == 404
    with httpx.Client(base_url=live_server, cookies=dict(owner.cookies), timeout=12) as client:
        with (
            client.stream("GET", url) as connection,
            client.stream("GET", f"{ORG}/stream", params=scope) as queue,
        ):
            queue.raise_for_status()
            queue_lines = queue.iter_lines()
            queue_version, kind, queue_href = next_frame(queue_lines)
            assert kind == "snapshot"
            connection.raise_for_status()
            lines = connection.iter_lines()
            before, kind, target = next_frame(lines)
            assert (kind, target) == ("snapshot", href)
            queued = owner.post(href + "/assessments")
            assert queued.status_code == 202
            assert next_frame(queue_lines) == (queue_version + 1, "proposals.changed", queue_href)
            assert assessment_worker() == 1
            assert next_frame(queue_lines) == (queue_version + 2, "proposals.changed", queue_href)
            rows = client.get(queue_href).json()["data"]
            assert next(row["assessment"]["status"] for row in rows if row["id"] == event_id) == outcome
            assert next_frame(lines) == (before + 1, "assessment.finished", href)
            result = client.get(href).json()["assessment"]
            assert (result["id"], result["status"]) == (queued.json()["assessment_id"], outcome)
        with client.stream("GET", url, headers={"Last-Event-ID": str(before)}) as connection:
            assert next_frame(connection.iter_lines()) == (before + 1, "snapshot", href)


def test_run_subscription_sees_committed_command(as_user, live_server):
    owner = as_user("sergey")
    shifts = owner.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    template = next(s["id"] for s in shifts if s["machine"] == "TPA-02")
    created = owner.post(f"{ORG}/runs", json={"template_shift_id": template, "speed": 1})
    created.raise_for_status()
    run_id = created.json()["id"]
    url = f"{ORG}/stream?run_id={run_id}"
    href = f"{ORG}/runs/{run_id}"
    with httpx.Client(base_url=live_server, cookies=dict(as_user("dmitry").cookies)) as limited:
        with limited.stream("GET", url) as connection:
            assert connection.status_code == 404
    with httpx.Client(base_url=live_server, cookies=dict(as_user("anna").cookies), timeout=12) as client:
        with client.stream("GET", url) as connection:
            connection.raise_for_status()
            lines = connection.iter_lines()
            before, kind, target = next_frame(lines)
            assert (kind, target) == ("snapshot", href)
            assert SimulationRunner().tick_run(run_id, utcnow() + timedelta(seconds=5))
            tick, kind, target = next_frame(lines)
            assert tick > before and (kind, target) == ("run.changed", href)
            assert client.get(href).json()["virtual_now"] > created.json()["virtual_now"]
            owner.post(href + "/commands", json={"action": "pause"}).raise_for_status()
            after, kind, target = next_frame(lines)
            assert after > tick and (kind, target) == ("run.changed", href)
            assert client.get(href).json()["status"] == "paused"


def test_subscription_requires_one_target(as_user, live_server):
    client = as_user("sergey")
    with httpx.Client(base_url=live_server, cookies=dict(client.cookies)) as viewer:
        for params in ({}, {"event_id": "one", "run_id": "two"}, {"shift_id": "one", "event_id": "two"}):
            with viewer.stream("GET", f"{ORG}/stream", params=params) as response:
                assert response.status_code == 422


def test_proposal_stream_follows_visible_queue(as_user, live_server):
    master, author = as_user("sergey"), as_user("dmitry")
    events = master.get(f"{ORG}/events", params={"source": "training-01"}).json()["data"]
    own = next(row for row in events if row["machine"] == "TPA-01")
    foreign = next(row for row in events if row["machine"] == "TPA-02")
    url = f"{ORG}/stream"
    params = {"queue_source": "training-01", "queue_shift": own["shift_id"]}
    with httpx.Client(base_url=live_server, cookies=dict(author.cookies), timeout=12) as client:
        with client.stream("GET", url, params={**params, "queue_shift": foreign["shift_id"]}) as denied:
            assert denied.status_code == 404
        with client.stream("GET", url, params=params) as connection:
            connection.raise_for_status()
            lines = connection.iter_lines()
            rev, kind, href = next_frame(lines)
            assert kind == "snapshot" and href == f"{ORG}/events?source=training-01&shift={own['shift_id']}"
            path = f"{ORG}/events/{own['id']}/proposals"
            row = author.post(path, json={"category": "other"})
            row.raise_for_status()
            assert next_frame(lines) == (rev + 1, "proposals.changed", href)
            author.post(path + f"/{row.json()['id']}/withdraw").raise_for_status()
            assert next_frame(lines) == (rev + 2, "proposals.changed", href)


def test_live_queue_reports_closed_stop_and_automatic_assessment(
    as_user, live_server, assessment_worker, fake_model, monkeypatch
):
    """Открытая очередь перечитывает остановку до и после разбора; дубликат не меняет версию."""
    monkeypatch.setenv("STREAM_AUTO_ASSESS", "true")
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "test-local-only")
    fake_model(
        {
            "status": "proposed",
            "category": "failure",
            "evidence_ids": ["alarm"],
            "conflict": False,
            "explanation": "Сработала защита насоса.",
        }
    )
    publisher = as_user("sergey")
    shift = uuid4().hex
    stopped = event(shift, "state_change", record_id="stop", start="2026-11-10T08:00:00+05:00", state="STOP")
    resumed = event(shift, "state_change", record_id="run", start="2026-11-10T08:06:00+05:00", state="RUN")
    alarm = event(shift, "message", record_id="alarm", time="2026-11-10T08:03:00+05:00", message="Защита насоса")
    publisher.post(STREAM, json={"events": [start(shift), stopped]}).raise_for_status()
    shifts = publisher.get(f"{ORG}/shifts", params={"source": "stream-01"}).json()["data"]
    shift_id = next(row["id"] for row in shifts if row["external_id"] == shift)
    params = {"queue_source": "stream-01", "queue_shift": shift_id}
    with httpx.Client(base_url=live_server, cookies=dict(publisher.cookies), timeout=12) as viewer:
        with viewer.stream("GET", f"{ORG}/stream", params=params) as response:
            response.raise_for_status()
            lines = response.iter_lines()
            before, kind, href = next_frame(lines)
            assert (before, kind) == (0, "snapshot")
            assert viewer.get(href).json()["data"] == []
            publisher.post(STREAM, json={"events": [resumed]}).raise_for_status()
            assert next_frame(lines) == (1, "proposals.changed", href)
            assert viewer.get(href).json()["data"][0]["assessment"] is None
            publisher.post(STREAM, json={"events": [alarm]}).raise_for_status()
            assert next_frame(lines) == (2, "proposals.changed", href)
            pending = viewer.get(href).json()["data"][0]["assessment"]
            assert pending["status"] == "running"
            assert publisher.post(STREAM, json={"events": [resumed, alarm]}).json() == {"accepted": 0, "duplicate": 2}
            with viewer.stream("GET", f"{ORG}/stream", params=params) as reconnect:
                assert next_frame(reconnect.iter_lines()) == (2, "snapshot", href)
            assert assessment_worker() == 1
            assert next_frame(lines) == (3, "proposals.changed", href)
            completed = viewer.get(href).json()["data"][0]["assessment"]
            assert (completed["id"], completed["status"]) == (pending["id"], "proposed")


def test_repair_stream_reports_event_transition(as_user, live_server):
    master = as_user("bob")
    base = "/api/v1/organizations/org-b"
    event = master.get(f"{base}/events", params={"source": "training-01"}).json()["data"][0]
    path = f"{base}/events/{event['id']}"
    before = master.get(path).json()["version"]
    master.put(path + "/decision", json={"expected_version": before, "category": "failure"}).raise_for_status()
    with httpx.Client(base_url=live_server, cookies=dict(master.cookies), timeout=12) as client:
        with client.stream("GET", base + "/stream", params={"repair_event_id": event["id"]}) as connection:
            connection.raise_for_status()
            lines = connection.iter_lines()
            rev, kind, href = next_frame(lines)
            assert (kind, href) == ("snapshot", path)
            master.put(
                path + f"/repairs/{before + 1}",
                json={"action": "assign", "expected_version": 0},
                headers={"Idempotency-Key": f"stream-repair-{before}"},
            ).raise_for_status()
            assert next_frame(lines) == (rev + 1, "repairs.changed", path)
