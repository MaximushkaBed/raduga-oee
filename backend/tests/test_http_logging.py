"""JSON-логи HTTP: request_id сквозной (заголовок, конверт ошибки, лог), в логах нет сырых значений.

Маркер LEAK подкладывается во все каналы, через которые бизнес-данные могли бы утечь в лог:
путь, query, cookie, заголовок, тело, текст исключения и exc.orig. Ни одна строка лога не должна
его содержать.
"""

import asyncio
import json
import logging
import os
import re

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from app.accounts.auth import COOKIE
from app.observability import JsonFormatter
from app.shifts import queries as shift_queries

LEAK = "LEAK-7f3a9c"
ORG = "/api/v1/organizations/raduga-demo"
ANALYSIS_ROUTE = "/api/v1/organizations/{org_slug}/shifts/{shift_id}/analysis"
HEX32 = re.compile(r"^[0-9a-f]{32}$")


class _Lines(logging.Handler):
    """Собирает строки ровно в том виде, в каком их напечатает обработчик stdout."""

    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.setFormatter(JsonFormatter("test-service", "test-release"))
        self.lines: list[str] = []

    def emit(self, record):
        self.lines.append(self.format(record))

    def events(self, name: str) -> list[dict]:
        return [e for e in map(json.loads, self.lines) if e["event"] == name]


@pytest.fixture
def logs(app_):
    handler = _Lines()
    root = logging.getLogger()
    old_level = root.level
    root.addHandler(handler)
    root.setLevel(logging.INFO)
    yield handler
    root.removeHandler(handler)
    root.setLevel(old_level)
    joined = "\n".join(handler.lines)
    assert LEAK not in joined, "сырое значение попало в лог"


def _client(app_, raise_errors=True) -> TestClient:
    c = TestClient(app_, raise_server_exceptions=raise_errors, headers={"User-Agent": LEAK})
    r = c.post("/api/v1/auth/login", json={"username": "sergey", "password": os.environ["DEMO_PASSWORD"]})
    assert r.status_code == 200, r.text
    c.cookies.set("probe", LEAK)
    return c


def _not_found(*_args, **_kwargs):
    raise HTTPException(404, {"code": "not_found", "message": "Смена не найдена."})


def test_success_event_has_stable_fields(app_, logs):
    r = TestClient(app_).get("/api/health", params={"q": LEAK})
    assert r.status_code == 200 and r.json() == {"ok": True}  # поведение API прежнее
    rid = r.headers["X-Request-ID"]
    assert HEX32.match(rid)
    (e,) = logs.events("http.request")
    assert e["request_id"] == rid
    assert e["route"] == "/api/health" and e["method"] == "GET" and e["status"] == 200
    assert e["level"] == "INFO" and e["service"] == "test-service" and e["release"] == "test-release"
    assert e["ts"].endswith("Z") and isinstance(e["duration_ms"], float)
    # штатная настройка: один JSON-обработчик stdout, сырой access-лог uvicorn выключен
    handlers = [h for h in logging.getLogger().handlers if h is not logs]
    (fmt,) = [h.formatter for h in handlers if isinstance(h.formatter, JsonFormatter)]
    assert fmt.service == "raduga-oee-backend" and fmt.release
    assert logging.getLogger("uvicorn.access").disabled


def test_client_request_id_is_ignored(app_, logs):
    r = TestClient(app_).get("/api/health", headers={"X-Request-ID": LEAK})
    assert HEX32.match(r.headers["X-Request-ID"])
    assert r.headers.get_list("X-Request-ID") == [r.headers["X-Request-ID"]]


def test_404_same_id_in_header_envelope_and_log(app_, logs, monkeypatch):
    monkeypatch.setattr(shift_queries, "get_shift", _not_found)
    c = _client(app_)
    r = c.get(f"{ORG}/shifts/{LEAK}/analysis", params={"token": LEAK})
    assert r.status_code == 404 and r.json()["error"]["code"] == "not_found"
    rid = r.headers["X-Request-ID"]
    assert r.json()["request_id"] == rid
    e = next(e for e in logs.events("http.request") if e["request_id"] == rid)
    assert e["route"] == ANALYSIS_ROUTE and e["status"] == 404


def test_unknown_route_and_body_not_logged(app_, logs):
    c = TestClient(app_)
    # маршрута нет: 404 без сборки SPA, 405 при её наличии (catch-all принимает только GET)
    unknown = c.delete(f"/api/v1/{LEAK}")
    assert unknown.status_code in (404, 405)
    assert unknown.json()["request_id"] == unknown.headers["X-Request-ID"]
    login = c.post("/api/v1/auth/login", json={"username": LEAK, "password": LEAK})
    assert login.status_code == 401
    events = logs.events("http.request")
    assert [e["status"] for e in events] == [unknown.status_code, 401]
    assert events[0]["route"] in (None, "/{path}")
    assert events[1]["route"] == "/api/v1/auth/login" and events[1]["method"] == "POST"


def test_server_error_envelope_without_exception_text(app_, logs, monkeypatch):
    def boom(*_args, **_kwargs):
        raise RuntimeError(f"SELECT * FROM shifts WHERE note = '{LEAK}'")

    monkeypatch.setattr(shift_queries, "get_shift", boom)
    r = _client(app_, raise_errors=False).get(f"{ORG}/shifts/{LEAK}/analysis")
    assert r.status_code == 500
    body = r.json()
    assert body["error"]["code"] == "internal_error" and LEAK not in r.text
    rid = r.headers["X-Request-ID"]
    assert body["request_id"] == rid
    e = next(e for e in logs.events("http.request") if e["request_id"] == rid)
    assert e["status"] == 500 and e["level"] == "ERROR" and e["error_type"] == "RuntimeError"
    assert e["route"] == ANALYSIS_ROUTE and e["stack"]


def test_integrity_conflict_does_not_log_orig(app_, logs, monkeypatch):
    def conflict(*_args, **_kwargs):
        raise IntegrityError(f"INSERT INTO t VALUES ('{LEAK}')", {"v": LEAK}, ValueError(f"duplicate {LEAK}"))

    monkeypatch.setattr(shift_queries, "get_shift", conflict)
    r = _client(app_).get(f"{ORG}/shifts/x/analysis")
    assert r.status_code == 409
    rid = r.headers["X-Request-ID"]
    assert r.json()["request_id"] == rid
    (e,) = logs.events("db.integrity_conflict")
    assert e["request_id"] == rid and e["error_type"] == "ValueError"


def test_parallel_requests_keep_their_own_id(app_, logs, monkeypatch):
    inner = logging.getLogger("raduga.test")

    def slow_not_found(*_args, **_kwargs):
        inner.info("внутри обработчика")  # лог из кода запроса должен нести id своего запроса
        _not_found()

    monkeypatch.setattr(shift_queries, "get_shift", slow_not_found)
    token = _client(app_).cookies[COOKIE]

    async def run():
        transport = httpx.ASGITransport(app=app_)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver", cookies={COOKIE: token}) as c:
            return await asyncio.gather(*(c.get(f"{ORG}/shifts/s{i}/analysis") for i in range(12)))

    responses = asyncio.run(run())
    ids = [r.headers["X-Request-ID"] for r in responses]
    assert len(set(ids)) == 12
    assert all(r.status_code == 404 and r.json()["request_id"] == r.headers["X-Request-ID"] for r in responses)
    access = {e["request_id"] for e in logs.events("http.request")}
    inside = [e["request_id"] for e in logs.events("log") if e["logger"] == "raduga.test"]
    assert set(ids) <= access
    assert sorted(inside) == sorted(ids)
