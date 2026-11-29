"""Доставка телеметрии в открытый обзор через настоящий HTTP-поток."""

import json
import socket
from threading import Thread
from uuid import uuid4

import httpx
import pytest
import uvicorn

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
