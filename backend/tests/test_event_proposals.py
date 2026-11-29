"""Версия причины сотрудника: права, видимость мастеру, повторная доставка и независимость от вердикта."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

ORG = "/api/v1/organizations/raduga-demo"


def event_path(client, machine="TPA-01"):
    events = client.get(f"{ORG}/events", params={"source": "training-01", "status": "all"}).json()["data"]
    return f"{ORG}/events/" + next(e["id"] for e in events if e["machine"] == machine)


def test_operator_proposal_is_visible_once_and_does_not_confirm_stop(as_user):
    master = as_user("sergey")
    operators = [as_user("dmitry"), as_user("dmitry")]
    path = event_path(master)
    before = master.get(path).json()
    analysis_url = f"{ORG}/shifts/{before['shift_id']}/analysis"
    analysis_before = master.get(analysis_url).json()
    record = before["evidence"][0]
    reference = {k: record[k] for k in ("kind", "record_id", "revision") if k in record}
    body = {"category": "failure", "comment": "Проверить давление.", "evidence": [reference]}
    start = Barrier(2)

    def submit(client):
        start.wait(timeout=5)
        return client.post(path + "/proposals", headers={"Idempotency-Key": "parallel-proposal"}, json=body)

    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(submit, operators))
    assert sorted(r.status_code for r in responses) == [200, 201]
    saved, replay = [r.json() for r in responses]
    assert (
        saved == replay
        and saved["evidence"] == [{**reference, "text": record["text"]}]
        and saved["author"] == "Дмитрий Соколов"
    )
    after = master.get(path).json()
    assert after["proposals"] == [*before["proposals"], saved]
    for key in ("decision", "version", "decision_history", "review_status", "duration_seconds", "evidence"):
        assert after[key] == before[key]
    analysis_after = master.get(analysis_url).json()
    assert analysis_after["downtime_by_category_seconds"] == analysis_before["downtime_by_category_seconds"]
    assert analysis_after["metrics"]["oee"] == analysis_before["metrics"]["oee"]
    operator = operators[0]
    assert operator.get(path).json()["permissions"]["propose"]
    assert operator.put(path + "/decision", json={"category": "failure", "expected_version": 0}).status_code == 403
    conflict = operator.post(
        path + "/proposals", headers={"Idempotency-Key": "parallel-proposal"}, json={**body, "category": "other"}
    )
    assert conflict.status_code == 409 and conflict.json()["error"]["code"] == "idempotency_conflict"


def test_proposal_scope_and_evidence_validation(as_user):
    master = as_user("sergey")
    operator = as_user("dmitry")
    path = event_path(master)
    body = {"category": "other"}
    assert as_user("viewer").post(path + "/proposals", json=body).status_code == 403
    assert operator.post(event_path(master, "TPA-02") + "/proposals", json=body).status_code == 404
    foreign = as_user("bob")
    other_org_path = path.replace("/raduga-demo/", "/org-b/")
    assert foreign.post(other_org_path + "/proposals", json=body).status_code == 404
    assert operator.post(path + "/proposals", json={"category": "unknown"}).status_code == 422
    bad = {"kind": "controller_message", "record_id": "чужое свидетельство"}
    r = operator.post(path + "/proposals", json={**body, "evidence": [bad]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "invalid_evidence"


def test_proposal_pins_note_revision_and_replays_after_edit(as_user):
    from sqlalchemy import delete

    from app.db.models.investigations import HumanProposal, MasterNote
    from app.db.session import session_factory

    client = as_user("sergey")
    path = event_path(client)
    card = client.get(path).json()
    added = client.post(
        f"{ORG}/notes",
        json={"shift_id": card["shift_id"], "start": card["start"], "end": card["end"], "comment": "Осмотр механизма"},
    )
    added.raise_for_status()
    note = added.json()
    key = {"Idempotency-Key": "proposal-before-note-edit"}
    body = {"category": "other", "evidence": [{"kind": "master_note", "record_id": note["record_id"], "revision": 1}]}
    try:
        saved = client.post(path + "/proposals", headers=key, json=body)
        assert saved.status_code == 201
        edited = client.post(
            f"{ORG}/notes/{note['note_id']}/revisions",
            json={"comment": "Уточнение после осмотра", "expected_revision": 1},
        )
        edited.raise_for_status()
        repeat = client.post(path + "/proposals", headers=key, json=body)
        assert repeat.status_code == 200 and repeat.json() == saved.json()
        assert client.post(path + "/proposals", json=body).status_code == 422
        assert saved.json()["evidence"] == [{**body["evidence"][0], "text": "Осмотр механизма"}]
        assert saved.json() in client.get(path).json()["proposals"]
    finally:
        with session_factory().begin() as db:
            db.execute(
                delete(HumanProposal).where(
                    HumanProposal.event_id == card["id"], HumanProposal.idempotency_key == key["Idempotency-Key"]
                )
            )
            db.execute(
                delete(MasterNote).where(
                    MasterNote.shift_id == card["shift_id"], MasterNote.record_id == note["record_id"]
                )
            )
