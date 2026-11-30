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


def test_stream_log_distinguishes_delivery_repeat_and_rollback(app_, logs):
    client = _client(app_)
    url = f"{ORG}/streams/stream-01/events"
    event = {
        "type": "shift",
        "row": {
            "shift_id": LEAK,
            "machine_id": "TPA-01",
            "product": LEAK,
            "start": "2026-11-10T08:00:00+05:00",
            "end": "2026-11-10T09:00:00+05:00",
            "planned_seconds": 3600,
            "ideal_cycle_s": 30,
            "active_cavities": 1,
            "target_good": 120,
        },
    }
    first = client.post(url, json={"events": [event]})
    repeat = client.post(url, json={"events": [event]})
    invalid = client.post(url, json={"events": [event, {"type": "cycle", "row": {"machine_id": "TPA-01"}}]})
    assert [r.status_code for r in (first, repeat, invalid)] == [200, 200, 422]
    accepted = logs.events("stream.accepted")
    assert [(e["request_id"], e["accepted"], e["duplicate"]) for e in accepted] == [
        (first.headers["X-Request-ID"], 1, 0),
        (repeat.headers["X-Request-ID"], 0, 1),
    ]
    (rejected,) = logs.events("stream.rejected")
    assert rejected["request_id"] == invalid.headers["X-Request-ID"]
    assert rejected["source_id"] == accepted[0]["source_id"]
    assert (rejected["index"], rejected["size"], rejected["error_code"]) == (
        1,
        2,
        invalid.json()["error"]["details"]["code"],
    )


def test_csv_receipt_in_log_links_preview_commit_and_replay(app_, logs):
    from pathlib import Path

    client = _client(app_)
    file = Path(__file__).resolve().parents[2] / "spec/data/participant/basic/S01/quality.csv"
    preview = client.post(
        f"{ORG}/imports/preview", data={"source": "training-01"}, files={"files": (file.name, file.read_bytes())}
    )
    preview.raise_for_status()
    batch_id = preview.json()["batch_id"]
    url = f"{ORG}/imports/{batch_id}/commit"
    first, repeat = client.post(url), client.post(url)
    first.raise_for_status()
    repeat.raise_for_status()
    (receipt,) = logs.events("import.previewed")
    assert receipt["request_id"] == preview.headers["X-Request-ID"] and receipt["can_commit"]
    committed = logs.events("import.committed")
    assert [e["request_id"] for e in committed] == [r.headers["X-Request-ID"] for r in (first, repeat)]
    assert [(e["inserted"], e["replayed"]) for e in committed] == [
        (first.json()["report"]["new_records"], False),
        (0, True),
    ]
    assert all(e["batch_id"] == batch_id and e["source_id"] == receipt["source_id"] for e in [receipt, *committed])


def test_assessment_logs_link_two_requests_to_one_worker_attempt(app_, logs, fake_model, assessment_worker):
    client = _client(app_)
    events = client.get(f"{ORG}/events", params={"source": "training-01", "status": "all"}).json()["data"]
    url = f"{ORG}/events/{events[0]['id']}/assessments"
    first, repeat = client.post(url), client.post(url)
    assert first.status_code == repeat.status_code == 202
    job = first.json()["assessment_id"]
    assert repeat.json()["assessment_id"] == job
    # Заведомо неверный ответ модели должен дать терминальную ошибку и остаться за пределами журнала.
    fake_model({"unexpected": LEAK})
    assert assessment_worker() == 1
    (queued,) = logs.events("assessment.queued")
    (reused,) = logs.events("assessment.reused")
    (claimed,) = logs.events("assessment.claimed")
    (finished,) = logs.events("assessment.attempt")
    assert all(e["assessment_id"] == job for e in (queued, reused, claimed, finished))
    assert (queued["request_id"], reused["request_id"]) == (
        first.headers["X-Request-ID"],
        repeat.headers["X-Request-ID"],
    )
    assert all("request_id" not in e and e["attempt"] == 1 for e in (claimed, finished))
    assert (finished["outcome"], finished["status"], finished["level"]) == ("done", "error", "ERROR")
    assert finished["duration_ms"] >= 0 and finished["error_code"]


def test_proposal_audit_only_records_committed_transitions(as_user, logs):
    client = as_user("dmitry")
    stop = client.get(f"{ORG}/events", params={"source": "training-01"}).json()["data"][0]
    url = f"{ORG}/events/{stop['id']}/proposals"
    headers = {"Idempotency-Key": "proposal-log-regression"}
    body = {"category": "other", "comment": LEAK}
    response = client.post(url, json=body, headers=headers)
    assert response.status_code == 201
    proposal_id = response.json()["id"]
    assert client.post(url, json=body, headers=headers).status_code == 200
    assert client.post(url, json={**body, "category": "failure"}, headers=headers).status_code == 409
    withdraw = client.post(f"{url}/{proposal_id}/withdraw")
    withdraw.raise_for_status()
    assert client.post(f"{url}/{proposal_id}/withdraw").status_code == 200
    for name, request in (("proposal.created", response), ("proposal.withdrawn", withdraw)):
        (event,) = logs.events(name)
        assert event["request_id"] == request.headers["X-Request-ID"]
        assert (event["event_id"], event["proposal_id"]) == (stop["id"], proposal_id)


def test_similar_stops_logs_result_and_reports_db_failure(app_, logs, monkeypatch):
    from sqlalchemy.exc import OperationalError

    from app.investigations import similar

    client = _client(app_, raise_errors=False)
    events = client.get(f"{ORG}/events", params={"source": "training-01"}).json()["data"]
    first = next(row for row in events if row["record_id"] == "S01-D0")
    url = f"{ORG}/events/{first['id']}/similar"
    ok = client.get(url)
    assert ok.status_code == 200 and ok.json() == []
    (entry,) = logs.events("investigation.similar_stops")
    assert entry["request_id"] == ok.headers["X-Request-ID"]
    assert entry["event_id"] == first["id"] and entry["count"] == 0

    def fail_read(*args, **kwargs):
        raise OperationalError("SELECT", {"comment": LEAK}, RuntimeError(LEAK))

    monkeypatch.setattr(similar, "matching_history_page", fail_read)
    failed = client.get(url)
    assert failed.status_code == 500 and failed.json()["error"]["code"] == "internal_error"
    assert failed.json()["request_id"] == failed.headers["X-Request-ID"]
    assert LEAK not in failed.text
    assert logs.events("http.request")[-1]["request_id"] == failed.headers["X-Request-ID"]
    assert logs.events("investigation.similar_stops") == [entry]
