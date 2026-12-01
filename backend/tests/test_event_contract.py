"""Связь HTTP-контракта расследований с записями PostgreSQL и входом модели."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from sqlalchemy import delete

from app.db.models.investigations import MasterNote
from app.db.models.shifts import Shift, StopEvent
from app.db.session import session_factory
from app.investigations import ai
from app.investigations.local_cause import local_cause_hint
from app.llm.port import ModelError

ORG = "/api/v1/organizations/org-b"


def test_queue_and_detail_contract(as_user, app_):
    client = as_user("bob")
    path = "/api/v1/organizations/{org_slug}/events"
    routes = app_.openapi()["paths"]
    for endpoint, contract in ((path, "EventQueue"), (path + "/{event_id}", "EventDetail")):
        schema = routes[endpoint]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        assert schema["$ref"] == f"#/components/schemas/{contract}"
    response = client.get(f"{ORG}/events", params={"source": "training-01"})
    response.raise_for_status()
    queue = response.json()
    assert queue["total"] == len(queue["data"]) > 0
    row = next(row for row in queue["data"] if row["record_id"] == "S01-D0")
    detail = client.get(f"{ORG}/events/{row['id']}").json()
    assert {field: detail[field] for field in row} == row
    message = next(record for record in detail["evidence"] if record["kind"] == "controller_message")
    note = next(
        record for record in detail["evidence"] if record["kind"] == "master_note" and record["origin"] == "import"
    )
    assert set(message) == {"record_id", "kind", "schema", "origin", "time", "text"}
    assert set(note) == {
        "record_id",
        "kind",
        "schema",
        "origin",
        "note_id",
        "start",
        "end",
        "text",
        "revision",
        "author",
        "created_at",
        "editable",
    }
    assert (message["schema"], note["schema"], note["created_at"], note["editable"]) == (
        "messages",
        "notes",
        None,
        False,
    )


def test_local_hint_uses_visible_evidence_without_creating_an_assessment(as_user, fake_model, capture_sql):
    model = fake_model({"unexpected": True})
    client = as_user("bob")
    queue = client.get(f"{ORG}/events", params={"source": "training-01", "status": "all"})
    queue.raise_for_status()
    event = next(row for row in queue.json()["data"] if row["record_id"] == "S01-D0")
    assert "local_cause_hint" not in event
    url = f"{ORG}/events/{event['id']}"
    with capture_sql() as statements:
        response = client.get(url)
        response.raise_for_status()
        card = response.json()
        assert client.get(url).json() == card
    hint = card["local_cause_hint"]
    assert hint == local_cause_hint(card["evidence"])
    assert hint["method"] == "naive_bayes_v1"
    assert set(hint["evidence_ids"]) <= {r["record_id"] for r in card["evidence"]}
    assert card["assessment"] == event["assessment"] and card["decision"] == event["decision"]
    assert all(not sql.lstrip().startswith(("insert ", "update ", "delete ")) for sql in statements)
    model.generate.assert_not_called()
    assert as_user("sergey").get(url).status_code == 404


def test_independent_notes_on_shift_with_long_external_code(as_user):
    clients = [as_user("bob"), as_user("bob")]
    [event, *_] = clients[0].get(f"{ORG}/events", params={"source": "training-01"}).json()["data"]
    with session_factory().begin() as db:
        original = db.get(StopEvent, event["id"]).shift
        shift = Shift(
            organization_id=original.organization_id,
            source_id=original.source_id,
            machine_id=original.machine_id,
            external_id="X" * 64,
            product=original.product,
            start=original.start,
            end=original.end,
            planned_seconds=original.planned_seconds,
            ideal_cycle_s=original.ideal_cycle_s,
            active_cavities=original.active_cavities,
            target_good=original.target_good,
        )
        db.add(shift)
        db.flush()
        body = {
            "shift_id": shift.id,
            "start": shift.start.isoformat(),
            "end": shift.end.isoformat(),
            "comment": "Осмотр",
        }
    start = Barrier(2)

    def add(client):
        start.wait(5)
        return client.post(f"{ORG}/notes", json=body)

    try:
        with ThreadPoolExecutor(2) as pool:
            results = list(pool.map(add, clients))
        for r in results:
            assert r.status_code == 201, r.text
        assert len({r.json()["record_id"] for r in results}) == 2
    finally:
        with session_factory().begin() as db:
            db.execute(delete(MasterNote).where(MasterNote.shift_id == body["shift_id"]))
            db.execute(delete(Shift).where(Shift.id == body["shift_id"]))


@pytest.mark.parametrize("category,records", [([], ["A0"]), ("failure", ["A0", "A0"])])
def test_malformed_category_and_ambiguous_evidence_are_model_errors(fake_model, category, records):
    fake_model(
        {
            "status": "proposed",
            "category": category,
            "explanation": "Проверено",
            "evidence_ids": ["A0"],
            "conflict": False,
        }
    )
    with pytest.raises(ModelError) as error:
        ai.run_assessment(ai.AssessmentInput({}, [{"record_id": record_id} for record_id in records]))
    assert error.value.code == "invalid_output"


def test_decision_and_version_match_when_another_master_writes_during_read(as_user):
    """Запись после SELECT решения воспроизводит переключение версий между чтениями карточки."""
    from sqlalchemy import event, func, select

    from app.db.models.accounts import User
    from app.db.models.investigations import MasterDecision
    from app.db.session import engine

    client = as_user("bob")
    stop = client.get(f"{ORG}/events", params={"source": "training-01"}).json()["data"][0]
    url = f"{ORG}/events/{stop['id']}"
    added = None

    def write_after_select(_conn, _cursor, statement, _params, _context, _many):
        nonlocal added
        if added is not None or not statement.startswith("SELECT") or "FROM master_decisions" not in statement:
            return
        added = MasterDecision(event_id=stop["id"], category="failure")
        with session_factory().begin() as db:
            added.author_user_id = db.scalar(select(User.id).where(User.username == "bob"))
            revision = db.scalar(select(func.max(MasterDecision.revision)).where(MasterDecision.event_id == stop["id"]))
            added.revision = (revision or 0) + 1
            db.add(added)

    event.listen(engine(), "after_cursor_execute", write_after_select)
    try:
        response = client.get(url)
        response.raise_for_status()
        detail = response.json()
        assert added is not None
        history = detail["decision_history"]
        assert detail["decision"] == (history[-1] if history else None)
        assert detail["version"] == (detail["decision"]["revision"] if detail["decision"] else 0)
    finally:
        event.remove(engine(), "after_cursor_execute", write_after_select)
        if added is not None:
            with session_factory().begin() as db:
                db.execute(delete(MasterDecision).where(MasterDecision.id == added.id))


def test_author_with_read_only_role_cannot_edit_previous_observation(as_user):
    from sqlalchemy import select

    from app.db.models.accounts import User

    client = as_user("anna")
    org = "/api/v1/organizations/raduga-demo"
    event = next(
        item
        for item in client.get(f"{org}/events", params={"source": "training-01"}).json()["data"]
        if item["record_id"] == "S01-D0"
    )
    with session_factory().begin() as db:
        shift = db.get(Shift, event["shift_id"])
        note = MasterNote(
            shift_id=shift.id,
            record_id="published-before-role-change",
            author_user_id=db.scalar(select(User.id).where(User.username == "anna")),
            origin="user",
            start=shift.start,
            end=shift.end,
            comment="Расписание наладки",
        )
        db.add(note)
    try:
        for url in (f"{org}/events/{event['id']}", f"{org}/shifts/{event['shift_id']}/episodes/1"):
            evidence = client.get(url).json()["evidence"]
            [own] = [row for row in evidence if row["record_id"] == note.record_id]
            assert own["editable"] is False
        denied = client.post(f"{org}/notes/{note.id}/revisions", json={"comment": "Правка", "expected_revision": 1})
        assert denied.status_code == 403
    finally:
        with session_factory().begin() as db:
            db.execute(delete(MasterNote).where(MasterNote.id == note.id))


def test_evidence_interval_requires_timezone():
    from sqlalchemy import select
    from sqlalchemy.exc import StatementError

    from app.investigations.evidence import interval_evidence

    with session_factory()() as db:
        stop = db.scalars(select(StopEvent).limit(1)).one()
        with pytest.raises(StatementError, match="naive datetime"):
            interval_evidence(db, stop.shift_id, stop.start.replace(tzinfo=None), stop.end)


def test_queue_batches_evidence_for_decisions_and_assessments(as_user, fake_model, assessment_worker):
    """Перенос заметки между двумя остановками меняет оба отпечатка, даже когда старая версия ещё пересекается."""
    from collections import Counter

    from sqlalchemy import event

    from app.db.models.investigations import CauseAssessment, MasterDecision
    from app.db.session import engine

    client = as_user("bob")
    queue = f"{ORG}/events"
    params = {"source": "training-01", "status": "all"}
    rows = client.get(queue, params=params).json()["data"]
    stops = [row for row in rows if row["shift_id"] == rows[0]["shift_id"]][:2]
    assert len(stops) == 2
    first, second = stops
    note = client.post(
        f"{ORG}/notes",
        json={"shift_id": first["shift_id"], "start": first["start"], "end": first["end"], "comment": "Осмотр"},
    )
    note.raise_for_status()
    note = note.json()
    decisions, assessments = [], []
    fake_model(
        {
            "status": "insufficient_evidence",
            "category": "none",
            "explanation": "Мало данных",
            "evidence_ids": [],
            "conflict": False,
        }
    )

    def check_queue(stale):
        reads = Counter()

        def record(_conn, _cursor, statement, _params, _context, _many):
            for table in ("controller_messages", "master_notes", "human_proposals"):
                if table in statement.lower():
                    reads[table] += 1

        event.listen(engine(), "before_cursor_execute", record)
        try:
            response = client.get(queue, params=params)
            response.raise_for_status()
        finally:
            event.remove(engine(), "before_cursor_execute", record)
        by_id = {row["id"]: row for row in response.json()["data"]}
        for stop in stops:
            listed = by_id[stop["id"]]
            detail = client.get(f"{queue}/{stop['id']}").json()
            assert listed["assessment"] == detail["assessment"]
            assert listed["assessment"]["stale"] is stale
            assert listed["review_status"] == detail["review_status"] == ("needs_review" if stale else "confirmed")
        assert reads == {"controller_messages": 1, "master_notes": 1, "human_proposals": 1}
        report = client.get(f"{ORG}/shifts/{first['shift_id']}/analysis").json()["accounting"]
        assert report["readiness"] == ("needs_review" if stale else "ready")
        assert report["pending_events"] == (2 if stale else 0)
        assert report["confirmed_counts"] == ({} if stale else {"other": 2})
        assert report["downtime_by_category_seconds"]["other"] == (0 if stale else 3000)
        assert report["downtime_by_category_seconds"]["pending"] == (3000 if stale else 0)
        assert report["exchange_status"] == "not_connected"
        path = f"{ORG}/machines/{first['machine']}/history"
        history = client.get(path, params={"source": "training-01"}).json()["stop_causes"]
        assert history["pending_events"] == sum(
            row["machine"] == first["machine"] and row["review_status"] != "confirmed" for row in by_id.values()
        )
        total = history["by_category"].get("other", {"shift_ids": []})
        assert (first["shift_id"] in total["shift_ids"]) is not stale
        if not stale:
            assert total["event_count"] >= 2 and total["planned_stop_seconds"] >= 3000

    try:
        for stop in stops:
            path = f"{queue}/{stop['id']}"
            accepted = client.post(path + "/assessments")
            accepted.raise_for_status()
            assessments.append(accepted.json()["assessment_id"])
            version = client.get(path).json()["version"]
            saved = client.put(
                path + "/decision",
                json={"category": "other", "expected_version": version, "based_on_assessment_id": None},
            )
            saved.raise_for_status()
            decisions.append(saved.json()["decision"]["id"])
        assert assessment_worker() == 2
        check_queue(False)
        moved = client.post(
            f"{ORG}/notes/{note['note_id']}/revisions",
            json={
                "expected_revision": 1,
                "start": second["start"],
                "end": second["end"],
                "comment": "Уточнён интервал",
            },
        )
        moved.raise_for_status()
        check_queue(True)
    finally:
        with session_factory().begin() as db:
            db.execute(delete(MasterDecision).where(MasterDecision.id.in_(decisions)))
            db.execute(delete(CauseAssessment).where(CauseAssessment.id.in_(assessments)))
            db.execute(
                delete(MasterNote).where(
                    MasterNote.shift_id == first["shift_id"], MasterNote.record_id == note["record_id"]
                )
            )
