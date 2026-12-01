"""Вертикальный путь S01 через API, ИИ на fixture-клиенте и права (A01–A09, R01–R08)."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app.investigations import ai

ORG = "/api/v1/organizations/raduga-demo"


def _s01(c, org=ORG):
    shifts = c.get(f"{org}/shifts", params={"source": "training-01"}).json()["data"]
    return next(s for s in shifts if s["external_id"] == "S01")


def _d0(c, org=ORG):
    sh = _s01(c, org)
    events = c.get(f"{org}/events", params={"source": "training-01", "shift": sh["id"]}).json()["data"]
    return sh, next(e for e in events if e["record_id"] == "S01-D0")


def test_unauthenticated_is_rejected(app_):
    from fastapi.testclient import TestClient

    assert TestClient(app_).get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 401


def test_s01_analysis_numbers(as_user):
    c = as_user("sergey")
    sh = _s01(c)
    a = c.get(f"{ORG}/shifts/{sh['id']}/analysis").json()
    mt = a["metrics"]
    assert (mt["planned_seconds"], mt["run_seconds"], mt["stop_seconds"]) == (27000, 24000, 3000)
    assert (mt["good"], mt["shortfall"], mt["rejected"]) == (1368, 132, 72)
    assert mt["oee"] == pytest.approx(0.76)
    assert a["observed_period"] is None
    assert a["cycle_modes"]["fast"] == {"mean_s": 30, "count": 480}
    assert a["cycle_modes"]["slow"] == {"mean_s": 40, "count": 240}
    assert a["basis"]["oee"]["good_units"] == 1368
    assert len(a["episodes"]) == 4 and len(a["events"]) == 2
    assert a["context"]["start"].endswith("+05:00")


def test_s10_listed_as_incomplete(as_user):
    c = as_user("anna")
    s10 = next(
        s for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if s["external_id"] == "S10"
    )
    assert s10["complete"] is False and s10["oee"] is None and s10["no_signal_seconds"] == 6000
    report = c.get(f"{ORG}/shifts/{s10['id']}/analysis").json()
    assert report["observed_period"] == {"oee": pytest.approx(2757 * 6 / 21000), "observed_seconds": 21000}
    assert report["metrics"]["oee"] is None and report["accounting"]["readiness"] == "incomplete"


def test_event_evidence_is_one_stop_with_two_records(as_user):
    c = as_user("sergey")
    _, d0 = _d0(c)
    e = c.get(f"{ORG}/events/{d0['id']}").json()
    assert e["shift_start"] == "2026-11-01T08:00:00+05:00"
    assert e["shift_end"] == "2026-11-01T16:00:00+05:00"
    assert e["duration_seconds"] == 1800
    assert [r["record_id"] for r in e["evidence"]] == ["S01-A0", "S01-N0"]
    assert e["review_status"] == "pending"


def test_raw_record_opens_in_source(as_user):
    c = as_user("sergey")
    r = c.get(f"{ORG}/sources/training-01/records", params={"schema": "messages", "record_id": "S01-A0"}).json()[
        "data"
    ][0]
    assert r["filename"] == "messages.csv" and r["row"] == 2 and r["payload"]["message"].startswith("Зафиксировано")


def test_assessment_with_model_fixture(as_user, fake_model, assessment_worker):
    fm = fake_model(
        {
            "status": "proposed",
            "category": "failure",
            "explanation": "Падение давления согласуется с устранённой течью.",
            "evidence_ids": ["S01-A0", "S01-N0"],
            "conflict": False,
        }
    )
    c = as_user("sergey")
    _, d0 = _d0(c)
    r = c.post(f"{ORG}/events/{d0['id']}/assessments")
    assert r.status_code == 202 and r.json()["status"] == "running"
    # до исполнителя модель не вызывается, карточка честно показывает «выполняется»
    assert c.get(f"{ORG}/events/{d0['id']}").json()["assessment"]["status"] == "running"
    fm.generate.assert_not_called()
    assert assessment_worker() == 1
    e = c.get(f"{ORG}/events/{d0['id']}").json()
    assert e["assessment"]["status"] == "proposed" and e["assessment"]["category"] == "failure"
    assert e["assessment"]["prompt_version"] == ai.PROMPT_VERSION
    assert {x["record_id"] for x in fm.generate.call_args.kwargs["payload"]["records"]} == {"S01-A0", "S01-N0"}


def test_repeated_assessment_request_reuses_running_task(as_user, fake_model, assessment_worker):
    """Параллельные запросы двух мастеров (как с двух процессов API) ставят в очередь одну оценку."""
    clients = [as_user("sergey"), as_user("sergey")]
    _, event = _d0(clients[0])
    detail = f"{ORG}/events/{event['id']}"
    url = f"{detail}/assessments"
    earlier = {a["id"] for a in clients[0].get(detail).json()["assessment_history"]}
    model = fake_model(
        lambda payload: {
            "status": "proposed",
            "category": "failure",
            "explanation": "Поломка по сообщению станка.",
            "evidence_ids": [payload["records"][0]["record_id"]],
            "conflict": False,
        }
    )
    start = Barrier(2)

    def post(client):
        start.wait(5)
        return client.post(url)

    with ThreadPoolExecutor(2) as pool:
        first, second = pool.map(post, clients)
    assert first.status_code == second.status_code == 202
    assert first.json()["status"] == second.json()["status"] == "running"
    assert first.json()["assessment_id"] == second.json()["assessment_id"]
    # пока оценка в очереди, повторный запрос тоже не создаёт второй
    assert clients[0].post(url).json()["assessment_id"] == first.json()["assessment_id"]
    assert assessment_worker() == 1
    model.generate.assert_called_once()
    history = clients[0].get(f"{ORG}/events/{event['id']}").json()["assessment_history"]
    assert [(h["id"], h["status"]) for h in history if h["id"] not in earlier] == [
        (first.json()["assessment_id"], "proposed")
    ]


def test_queued_assessment_survives_downtime_with_original_evidence(as_user, fake_model, assessment_worker, request):
    """После простоя исполнителей разбирается снимок на момент запроса, даже если мастер добавил запись."""
    from datetime import timedelta

    from fastapi.testclient import TestClient

    from app.db.models.investigations import CauseAssessment, MasterNote
    from app.db.session import session_factory
    from app.db.types import utcnow
    from app.main import app

    client = as_user("sergey")
    _, stop = _d0(client)
    url = f"{ORG}/events/{stop['id']}"
    requested = client.post(f"{url}/assessments")
    assert requested.status_code == 202
    assessment_id = requested.json()["assessment_id"]
    with session_factory().begin() as db:
        queued = db.get(CauseAssessment, assessment_id)
        original_ids = set(queued.input_record_ids)
        queued.created_at = utcnow() - timedelta(days=1)
    note = client.post(
        f"{ORG}/notes",
        json={
            "shift_id": stop["shift_id"],
            "start": stop["start"],
            "end": stop["end"],
            "comment": "Уточнение после запроса оценки.",
        },
    )
    assert note.status_code == 201

    def remove_note():
        with session_factory().begin() as db:
            db.delete(db.get(MasterNote, note.json()["note_id"]))

    request.addfinalizer(remove_note)
    # Вход в контекст запускает полный ASGI lifespan дополнительного экземпляра API.
    with TestClient(app) as another_api:
        assert another_api.get("/api/health").json() == {"ok": True}
    assert client.post(f"{url}/assessments").json()["assessment_id"] == assessment_id

    model = fake_model(
        {
            "status": "proposed",
            "category": "other",
            "explanation": "По исходным записям.",
            "evidence_ids": [min(original_ids)],
            "conflict": False,
        }
    )
    assert assessment_worker() == 1
    sent = model.generate.call_args.kwargs["payload"]["records"]
    assert {r["record_id"] for r in sent} == original_ids
    history = client.get(url).json()["assessment_history"]
    saved = next(entry for entry in history if entry["id"] == assessment_id)
    assert saved["status"] == "proposed" and saved["stale"]


def test_unknown_evidence_id_is_rejected(as_user, fake_model, assessment_worker):
    fake_model(
        {"status": "proposed", "category": "failure", "explanation": "x", "evidence_ids": ["S01-A9"], "conflict": False}
    )
    c = as_user("sergey")
    _, d0 = _d0(c)
    assert c.post(f"{ORG}/events/{d0['id']}/assessments").status_code == 202
    assert assessment_worker() == 1
    a = c.get(f"{ORG}/events/{d0['id']}").json()["assessment"]
    assert a["status"] == "error" and a["error"]["code"] == "invalid_output" and a["category"] is None


def test_model_disabled_is_honest_error(as_user, assessment_worker):
    c = as_user("sergey")
    _, d0 = _d0(c)
    assert c.post(f"{ORG}/events/{d0['id']}/assessments").status_code == 202
    assert assessment_worker() == 1
    a = c.get(f"{ORG}/events/{d0['id']}").json()["assessment"]
    # отсутствие ключа — окончательный итог, а не повод для повторов
    assert a["status"] == "error" and a["error"]["code"] == "not_configured"


def test_decision_flow_versions_idempotency_and_invariants(as_user):
    c = as_user("sergey")
    sh, d0 = _d0(c)
    url = f"{ORG}/events/{d0['id']}/decision"
    version = c.get(f"{ORG}/events/{d0['id']}").json()["version"]
    r = c.put(
        url,
        json={"category": "other", "comment": "Уточнено мастером", "expected_version": version},
        headers={"Idempotency-Key": "k-1"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["decision"]["category"] == "other" and body["decision"]["author"] == "Сергей Волков"
    cats = body["downtime_by_category_seconds"]
    assert cats["other"] == 1800 and cats["pending"] == 1200 and cats["total"] == 3000
    assert body["invariants"]["stop_seconds"] == 3000 and body["invariants"]["oee"] == pytest.approx(0.76)
    # повтор с тем же ключом — без второго эффекта
    again = c.put(
        url,
        json={"category": "other", "comment": "Уточнено мастером", "expected_version": version},
        headers={"Idempotency-Key": "k-1"},
    )
    assert again.status_code == 200 and again.json()["replayed"] and again.json()["decision"]["revision"] == version + 1
    # устаревшая версия — 409
    stale = c.put(url, json={"category": "failure", "expected_version": version})
    assert stale.status_code == 409 and stale.json()["error"]["code"] == "version_conflict"
    # решение сохранено и видно в анализе смены
    a = c.get(f"{ORG}/shifts/{sh['id']}/analysis").json()
    assert a["metrics"]["oee"] == pytest.approx(0.76)
    assert next(e for e in a["events"] if e["id"] == d0["id"])["review_status"] == "confirmed"


def test_operator_cannot_decide_but_reads_own_machine(as_user):
    c = as_user("dmitry")
    sh, d0 = _d0(c)
    assert c.get(f"{ORG}/shifts/{sh['id']}/analysis").status_code == 200
    r = c.put(f"{ORG}/events/{d0['id']}/decision", json={"category": "failure", "expected_version": 99})
    assert r.status_code == 403


def test_operator_does_not_see_other_machine(as_user):
    c = as_user("dmitry")
    shifts = c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    assert {s["machine"] for s in shifts} == {"TPA-01"}
    manager = as_user("anna")
    s02 = next(
        s
        for s in manager.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
        if s["external_id"] == "S02"
    )
    assert c.get(f"{ORG}/shifts/{s02['id']}/analysis").status_code == 404


def test_admin_without_production_role(as_user):
    admin = as_user("alexey")
    assert admin.get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 403
    assert admin.get(f"{ORG}/events", params={"source": "training-01"}).status_code == 403
    sh, d0 = _d0(as_user("sergey"))
    assert admin.get(f"{ORG}/events/{d0['id']}").status_code == 404
    assert admin.post(f"{ORG}/events/{d0['id']}/assessments").status_code == 404


def test_manager_reads_but_cannot_confirm(as_user):
    c = as_user("anna")
    _, d0 = _d0(c)
    assert c.get(f"{ORG}/events/{d0['id']}").json()["permissions"]["decide"] is False
    assert (
        c.put(f"{ORG}/events/{d0['id']}/decision", json={"category": "failure", "expected_version": 0}).status_code
        == 403
    )


def test_other_company_is_isolated(as_user):
    b = as_user("bob")
    _, d0_a = _d0(as_user("sergey"))
    assert b.get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 404
    assert b.get(f"/api/v1/organizations/org-b/events/{d0_a['id']}").status_code == 404
    assert (
        b.put(
            f"/api/v1/organizations/org-b/events/{d0_a['id']}/decision",
            json={"category": "other", "expected_version": 0},
        ).status_code
        == 404
    )


def test_late_model_reply_cannot_overwrite_interrupted_assessment(as_user, fake_model, assessment_worker):
    """После прерывания анализа ответ модели уже не может изменить историю остановки."""
    from datetime import timedelta

    from sqlalchemy import update

    from app.db.models.investigations import CauseAssessment
    from app.db.session import session_factory
    from app.db.types import utcnow
    from app.investigations.assessments import MAX_ATTEMPTS, finish_exhausted_assessments

    client = as_user("sergey")
    _, event = _d0(client)

    def interrupted_reply(payload):
        with session_factory().begin() as db:
            db.execute(
                update(CauseAssessment)
                .where(CauseAssessment.event_id == event["id"], CauseAssessment.status == "running")
                .values(attempts=MAX_ATTEMPTS, lease_until=utcnow() - timedelta(seconds=1))
            )
            assert finish_exhausted_assessments(db, event_id=event["id"]) == 1
        return {
            "status": "proposed",
            "category": "failure",
            "explanation": "Ответ пришёл после прерывания.",
            "evidence_ids": [payload["records"][0]["record_id"]],
            "conflict": False,
        }

    fake_model(interrupted_reply)
    url = f"{ORG}/events/{event['id']}"
    assert client.post(f"{url}/assessments").status_code == 202
    assert assessment_worker() == 1
    assessment = client.get(url).json()["assessment"]
    assert assessment["status"] == "error" and assessment["error"]["code"] == "interrupted"
    assert assessment["category"] is None
