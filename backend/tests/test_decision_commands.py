"""HTTP-контракт решения мастера при повторе команды и конкурентной записи."""

import time
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.accounts.auth import COOKIE
from app.db import session as database
from app.db.models.accounts import Membership, RoleAssignment, User
from app.db.models.investigations import StopEvent


@pytest.fixture
def decision_url(as_user):
    client = as_user("bob")
    events_url = "/api/v1/organizations/org-b/events"
    response = client.get(events_url, params={"source": "training-01"})
    response.raise_for_status()
    event = response.json()["data"][0]
    url = f"{events_url}/{event['id']}"
    return client, url, client.get(url).json()["version"]


def test_replay_after_correction(decision_url):
    client, event_url, version = decision_url
    url = f"{event_url}/decision"
    headers = {"Idempotency-Key": "first-choice"}
    first = {"expected_version": version, "category": "other", "comment": "  Проверено  "}
    client.put(url, json=first, headers=headers).raise_for_status()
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
    assert result["replayed"] and result["applied_revision"] == version + 1
    assert result["decision"] == updated.json()["decision"]
    assert result["decision"]["revision"] == version + 2
    assert result["downtime_by_category_seconds"] == updated.json()["downtime_by_category_seconds"]
    assert client.get(event_url).json()["version"] == version + 2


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
def test_revoked_access_while_replay_waits_for_event(app_, decision_url, change, status):
    """Пока повтор ждёт блокировку, мастер может выйти или утратить право подтверждения причины."""
    engine = database.engine()
    if engine.dialect.name != "postgresql":
        pytest.skip("Ожидание строчной блокировки наблюдаем через PostgreSQL")
    client, url, version = decision_url
    event_id = url.rsplit("/", 1)[-1]
    options = {
        "json": {"category": "other", "expected_version": version},
        "headers": {"Idempotency-Key": f"before-{change}"},
    }
    client.put(f"{url}/decision", **options).raise_for_status()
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
            waiting = pool.submit(client.put, f"{url}/decision", **options)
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
