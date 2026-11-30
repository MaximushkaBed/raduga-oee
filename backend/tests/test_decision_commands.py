"""HTTP-контракт решения мастера при повторе команды и конкурентной записи."""

import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event, select, text

from app.accounts.auth import COOKIE
from app.db import session as database
from app.db.models.accounts import Membership, RoleAssignment, User
from app.db.models.shifts import StopEvent


@pytest.fixture
def decision_url(as_user):
    client = as_user("bob")
    events_url = "/api/v1/organizations/org-b/events"
    response = client.get(events_url, params={"source": "training-01"})
    response.raise_for_status()
    event = response.json()["data"][0]
    url = f"{events_url}/{event['id']}"
    return client, url, client.get(url).json()["version"]


def test_replay_after_correction(decision_url, caplog):
    client, event_url, version = decision_url
    url = f"{event_url}/decision"
    headers = {"Idempotency-Key": "first-choice"}
    first = {"expected_version": version, "category": "other", "comment": "  Проверено  "}
    original = client.put(url, json=first, headers=headers)
    original.raise_for_status()
    second = {"expected_version": version + 1, "category": "failure"}
    updated = client.put(url, json=second)
    updated.raise_for_status()

    for change in ({"category": "failure"}, {"comment": "Изменено"}, {"expected_version": version + 1}):
        refused = client.put(url, json=first | change, headers=headers)
        assert refused.status_code == 409
        assert refused.json()["error"]["code"] == "idempotency_conflict"

    replay = client.put(url, json=first | {"comment": "Проверено"}, headers=headers)
    replay.raise_for_status()
    result = replay.json()
    assert result["allocation"] == original.json()["allocation"]
    assert result["allocation"]["to_category"] == "other"
    assert updated.json()["allocation"]["from_category"] == "other"
    assert updated.json()["allocation"]["to_category"] == "failure"
    assert result["replayed"] and result["applied_revision"] == version + 1
    assert result["decision"] == updated.json()["decision"]
    assert result["decision"]["revision"] == version + 2
    assert result["downtime_by_category_seconds"] == updated.json()["downtime_by_category_seconds"]
    assert client.get(event_url).json()["version"] == version + 2
    queue_url, event_id = event_url.rsplit("/", 1)
    queue = client.get(queue_url, params={"source": "training-01", "status": "all"})
    queue.raise_for_status()
    assert next(row["decision"] for row in queue.json()["data"] if row["id"] == event_id) == result["decision"]
    confirmed = [r.fields for r in caplog.records if getattr(r, "event", None) == "decision.confirmed"]
    assert confirmed == [{"event_id": event_id, "revision": rev} for rev in (version + 1, version + 2)]


def test_queue_reads_latest_decisions_in_one_query(as_user):
    """Очередь показывает последнюю ревизию каждой строки независимо от числа остановок."""
    client = as_user("sergey")
    path = "/api/v1/organizations/raduga-demo/events"
    params = {"source": "training-01", "status": "all"}
    queries = []

    def record_read(_conn, _cursor, statement, _params, _context, _many):
        if "master_decisions" in statement.lower():
            queries.append(statement)

    engine = database.engine()
    event.listen(engine, "before_cursor_execute", record_read)
    try:
        response = client.get(path, params=params)
        response.raise_for_status()
    finally:
        event.remove(engine, "before_cursor_execute", record_read)

    rows = response.json()["data"]
    assert len(rows) > 1
    assert len(queries) == 1
    for row in rows:
        detail = client.get(f"{path}/{row['id']}")
        detail.raise_for_status()
        history = detail.json()["decision_history"]
        assert row["decision"] == (history[-1] if history else None)


@pytest.mark.parametrize("same_key", [True, False])
def test_concurrent_decision_writers(as_user, decision_url, same_key):
    """У двух вкладок свои сессии HTTP и БД, но одна и та же прочитанная версия события."""
    reader, event_url, version = decision_url
    clients = [as_user("bob"), as_user("bob")]
    start = Barrier(2)

    def write(index):
        key = f"concurrent-{version}-{0 if same_key else index}"
        start.wait(timeout=10)
        return clients[index].put(
            f"{event_url}/decision",
            headers={"Idempotency-Key": key},
            json={"expected_version": version, "category": "failure"},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(write, range(2)))
    assert sorted(r.status_code for r in results) == ([200, 200] if same_key else [200, 409])
    if same_key:
        assert sorted(r.json()["replayed"] for r in results) == [False, True]
        assert all(r.json()["applied_revision"] == version + 1 for r in results)
    else:
        conflict = next(r.json()["error"] for r in results if r.status_code == 409)
        assert conflict["code"] == "version_conflict"
        assert conflict["details"]["current_version"] == version + 1
    assert reader.get(event_url).json()["version"] == version + 1


@pytest.mark.parametrize(("change", "status"), [("logout", 401), ("role", 403)])
@pytest.mark.parametrize("operation", ["decision", "repair"])
def test_revoked_access_while_replay_waits_for_event(app_, decision_url, change, status, operation):
    """Пока повтор ждёт блокировку, мастер может выйти или утратить право подтверждения причины."""
    engine = database.engine()
    client, url, version = decision_url
    event_id = url.rsplit("/", 1)[-1]
    options = {
        "json": {"category": "other", "expected_version": version},
        "headers": {"Idempotency-Key": f"before-{operation}-{change}"},
    }
    client.put(f"{url}/decision", **options).raise_for_status()
    command_url = f"{url}/decision"
    if operation == "repair":
        command_url = f"{url}/repairs/{version + 1}"
        options = {
            "json": {"action": "assign", "expected_version": 0},
            "headers": {"Idempotency-Key": f"repair-replay-{version}"},
        }
        client.put(command_url, **options).raise_for_status()
    assignment = RoleAssignment.__table__
    with engine.connect() as conn:
        grant_id = conn.scalar(
            select(RoleAssignment.id)
            .join(Membership)
            .join(User)
            .where(User.username == "bob", RoleAssignment.role == "master")
        )
    assert grant_id
    try:
        with ThreadPoolExecutor(max_workers=1) as pool, engine.begin() as holder:
            holder.execute(select(StopEvent.id).where(StopEvent.id == event_id).with_for_update()).scalar_one()
            pid = holder.scalar(text("SELECT pg_backend_pid()"))
            waiting = pool.submit(client.put, command_url, **options)
            # Проверяем, что запрос уже прошёл авторизацию и действительно ждёт нашу транзакцию.
            with engine.connect().execution_options(isolation_level="AUTOCOMMIT") as monitor:
                deadline = time.monotonic() + 10
                blocked = text("SELECT EXISTS (SELECT FROM pg_stat_activity WHERE :pid = ANY(pg_blocking_pids(pid)))")
                while not monitor.scalar(blocked, {"pid": pid}):
                    assert time.monotonic() < deadline, "Запрос не дошёл до блокировки остановки"
                    time.sleep(0.02)
            if change == "logout":
                with TestClient(app_, cookies={COOKIE: client.cookies[COOKIE]}) as browser:
                    browser.post("/api/v1/auth/logout").raise_for_status()
            else:
                holder.execute(assignment.update().where(assignment.c.id == grant_id).values(role="viewer"))
        assert waiting.result().status_code == status
    finally:
        if change == "role":
            with engine.begin() as conn:
                conn.execute(assignment.update().where(assignment.c.id == grant_id).values(role="master"))


def test_decision_assessment_reference_and_legacy_replay(decision_url, fake_model, assessment_worker, as_user):
    """Другая вкладка запускает новый анализ. Мастер подтверждает именно прежнюю оценку либо решает вручную."""
    client, event_url, version = decision_url
    url = f"{event_url}/decision"
    fake_model(
        lambda p: {
            "status": "proposed",
            "category": "other",
            "explanation": "Проверено",
            "evidence_ids": [p["records"][0]["record_id"]],
            "conflict": False,
        }
    )

    def assess(c, event):
        response = c.post(f"{event}/assessments")
        response.raise_for_status()
        return response.json()["assessment_id"]

    first = assess(client, event_url)
    assert assessment_worker() == 1
    second = assess(client, event_url)
    body = {"category": "other", "expected_version": version}
    # Потенциальные ссылки из другой организации, другой остановки либо ещё не готовые
    # выглядят для клиента одинаково и не меняют ни историю, ни счётчик версий.
    other_client = as_user("sergey")
    foreign_path = "/api/v1/organizations/raduga-demo/events"
    other = other_client.get(foreign_path, params={"source": "training-01"}).json()["data"][0]
    foreign = assess(other_client, f"{foreign_path}/{other['id']}")
    unknown = "missing-id"
    for reference in (unknown, second, foreign):
        refused = client.put(url, json=body | {"based_on_assessment_id": reference})
        assert refused.status_code == 422
        assert refused.json()["error"]["code"] == "invalid_assessment"
    assert assessment_worker() == 2
    foreign_done = client.put(url, json=body | {"based_on_assessment_id": foreign})
    assert foreign_done.status_code == 422
    assert client.get(event_url).json()["version"] == version

    chosen = body | {"based_on_assessment_id": first}
    key = {"Idempotency-Key": "choose-old-assessment"}
    accepted = client.put(url, json=chosen, headers=key)
    accepted.raise_for_status()
    assert accepted.json()["decision"]["based_on_assessment_id"] == first
    for reference in (None, second):
        conflict = client.put(url, json=chosen | {"based_on_assessment_id": reference}, headers=key)
        assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "idempotency_conflict"
    assert client.put(url, json=chosen, headers=key).json()["replayed"]

    manual = client.put(url, json=body | {"based_on_assessment_id": None, "expected_version": version + 1})
    manual.raise_for_status()
    assert manual.json()["decision"]["based_on_assessment_id"] is None

    old_key = {"Idempotency-Key": "legacy-reference"}
    old_body = body | {"expected_version": version + 2}
    legacy = client.put(url, json=old_body, headers=old_key)
    legacy.raise_for_status()
    assert legacy.json()["decision"]["based_on_assessment_id"] == second
    third = assess(client, event_url)
    # Старый запрос без поля тоже повторяется, даже если к этому времени запущен новый анализ.
    replay = client.put(url, json=old_body, headers=old_key)
    replay.raise_for_status()
    assert replay.json()["replayed"] and replay.json()["decision"]["based_on_assessment_id"] == second

    fake_model({"invalid": "output"})
    assert assessment_worker() == 1
    failed = client.put(url, json=body | {"expected_version": version + 3, "based_on_assessment_id": third})
    assert failed.status_code == 422 and failed.json()["error"]["code"] == "invalid_assessment"


def test_confirm_requires_seen_evidence_and_replays_original_snapshot(as_user, decision_url, caplog):
    """Правка заметки в другой сессии требует нового чтения, а доставленный повтор остаётся безопасным."""
    master, path, version = decision_url
    author = as_user("bob")
    notes = "/api/v1/organizations/org-b/notes"
    detail = master.get(path).json()
    note = author.post(
        notes,
        json={
            "shift_id": detail["shift_id"],
            "start": detail["start"],
            "end": detail["end"],
            "comment": "Проверяем подачу масла.",
        },
    )
    note.raise_for_status()
    observed = master.get(path).json()
    assert observed["evidence_hash"] != detail["evidence_hash"]
    url = path + "/decision"
    key = {"Idempotency-Key": "snapshot-test"}
    body = {"category": "failure", "expected_version": version, "expected_evidence_hash": observed["evidence_hash"]}
    edit = f"{notes}/{note.json()['note_id']}/revisions"
    changed = author.post(edit, json={"expected_revision": 1, "comment": "Давление в норме."})
    changed.raise_for_status()
    refused = master.put(url, json=body, headers=key)
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "evidence_changed"
    assert [r.fields for r in caplog.records if getattr(r, "event", None) == "decision.evidence_changed"] == [
        {"event_id": detail["id"], "revision": version}
    ]
    current = master.get(path).json()
    assert current["decision_history"] == observed["decision_history"]
    assert current["evidence_hash"] != observed["evidence_hash"]
    assert master.put(url, json=body | {"expected_evidence_hash": "invalid"}).status_code == 422
    accepted_body = body | {"expected_evidence_hash": current["evidence_hash"]}
    saved = master.put(url, json=accepted_body, headers=key)
    saved.raise_for_status()
    author.post(
        f"{notes}/{changed.json()['note_id']}/revisions",
        json={"expected_revision": 2, "comment": "Проверено повторно."},
    ).raise_for_status()
    replay = master.put(url, json=accepted_body, headers=key)
    replay.raise_for_status()
    assert replay.json()["replayed"] and replay.json()["applied_revision"] == version + 1
    assert master.get(path).json()["review_status"] == "needs_review"
    assert master.put(url, json=body, headers=key).json()["error"]["code"] == "idempotency_conflict"
