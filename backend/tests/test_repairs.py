"""Реальный переход между мастером и наладчиками, конкуренция и история прежней версии."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import delete, select, update

from app.db.models.accounts import Membership, RoleAssignment, User
from app.db.models.investigations import MasterDecision
from app.db.session import session_factory

ORG = "/api/v1/organizations/raduga-demo"
SOURCE = {"source": "training-01"}


@pytest.fixture
def repair_stop(as_user):
    master = as_user("sergey")
    queue = master.get(f"{ORG}/events", params=SOURCE).json()["data"]
    row = next(row for row in queue if row["shift"] == "S09")
    path = f"{ORG}/events/{row['id']}"
    before = master.get(path).json()["version"]
    try:
        yield master, row, path, before
    finally:
        with session_factory().begin() as db:
            db.execute(
                delete(MasterDecision).where(MasterDecision.event_id == row["id"], MasterDecision.revision > before)
            )


def command(client, path, action, key, result=None):
    return client.put(
        path,
        headers={"Idempotency-Key": key},
        json={"action": action, "expected_version": ("assign", "accept", "close").index(action), "result": result},
    )


def test_repair_lifecycle(as_user, repair_stop):
    master, event, path, before = repair_stop
    revision = before + 1
    url = f"{path}/repairs/{revision}"
    assert command(master, url, "assign", "early").status_code == 409
    first = master.put(path + "/decision", json={"expected_version": before, "category": "failure"})
    first.raise_for_status()
    assert master.get(path).json()["can_assign_repair"]
    tech = as_user("maintenance")
    rights = tech.get(f"{ORG}/capabilities").json()["permissions"]
    assert rights["repairs.execute"]["any"] and not rights["repairs.assign"]["any"]
    assert command(tech, url, "assign", "assign").status_code == 403
    assigned = command(master, url, "assign", "assign")
    assigned.raise_for_status()
    assert assigned.json()["repair_seconds"] is None
    assert command(master, url, "assign", "assign").json() == assigned.json()
    assert command(master, url, "assign", "second-key").status_code == 409
    assert not master.get(path).json()["can_assign_repair"]
    changed = master.put(path + "/decision", json={"expected_version": revision, "category": "other"})
    changed.raise_for_status()
    assert changed.json()["invariants"] == first.json()["invariants"]
    queue = f"{ORG}/events"
    assert event["id"] in {r["id"] for r in tech.get(queue, params={**SOURCE, "status": "repair"}).json()["data"]}
    assert (
        command(master, f"{path}/repairs/{revision + 1}", "assign", "assign").json()["error"]["code"]
        == "idempotency_conflict"
    )

    def set_operator_role(role):
        with session_factory().begin() as db:
            grant = select(RoleAssignment.id).join(Membership).join(User).where(User.username == "dmitry")
            db.execute(update(RoleAssignment).where(RoleAssignment.id.in_(grant)).values(role=role))

    set_operator_role("maintenance")
    try:
        technicians = [tech, as_user("dmitry")]
        start = Barrier(2)

        def accept(index):
            start.wait(timeout=8)
            return command(technicians[index], url, "accept", "claim")

        with ThreadPoolExecutor(max_workers=2) as pool:
            attempts = list(pool.map(accept, range(2)))
        assert sorted(r.status_code for r in attempts) == [200, 409]
        winner, loser = technicians if attempts[0].status_code == 200 else technicians[::-1]
        assert command(loser, url, "close", "other", "Чужая запись").status_code == 403
        assert command(winner, url, "close", "empty", " ").status_code == 422
        closed = command(winner, url, "close", "finish", " Заменён датчик ")
        closed.raise_for_status()
        result = closed.json()
        assert result["repair_seconds"] >= 0 and result["result"] == "Заменён датчик"
        assert result["decision_revision"] == revision
        assert command(winner, url, "close", "finish", "Заменён датчик").json() == result
        assert command(winner, url, "close", "finish", "Другая запись").status_code == 409
        assert not any(
            r["id"] == event["id"] for r in tech.get(queue, params={**SOURCE, "status": "repair"}).json()["data"]
        )
        history = master.get(f"{ORG}/machines/TPA-01/history", params=SOURCE).json()["repairs"]
        assert command(master, url, "assign", "assign").json() == result
        metrics = master.get(f"{ORG}/shifts/{event['shift_id']}/analysis").json()["metrics"]
        assert {key: metrics[key] for key in ("stop_seconds", "oee")} == first.json()["invariants"]
        assert result in history
        assert result in master.get(path).json()["repairs"]
        assert result not in master.get(f"{ORG}/machines/TPA-02/history", params=SOURCE).json()["repairs"]
        assert command(as_user("bob"), url.replace("raduga-demo", "org-b"), "accept", "foreign").status_code == 404
    finally:
        set_operator_role("operator")
