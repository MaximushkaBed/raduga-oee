"""Первичный разбор внешней остановки. Пакеты, очередь PostgreSQL и исполнитель проходят штатный путь."""

from dataclasses import replace
from uuid import uuid4

import pytest
from test_live_ingestion import ORG, STREAM, event, start

from app.accounts.auth import Grant
from app.sources import stream_routes

BEGIN = "2026-11-10T08:00:00+05:00"
ALARM = "2026-11-10T08:03:00+05:00"
END = "2026-11-10T08:10:00+05:00"


@pytest.fixture(autouse=True)
def model_environment(monkeypatch):
    """Конфигурация модели контролируется тестом даже при заданном окружении разработчика."""
    monkeypatch.delenv("STREAM_AUTO_ASSESS", raising=False)
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "test-local-only")


def _stop(shift):
    return event(shift, "state_change", record_id="stop", start=BEGIN, state="STOP")


def _resume(shift):
    return event(shift, "state_change", record_id="restart", start=END, state="RUN")


def _message(shift, time=ALARM):
    return event(shift, "message", record_id="alarm", time=time, message="Сработала защита гидронасоса")


def _note(shift):
    return event(shift, "note", record_id="journal", start=ALARM, end=END, comment="Насос отключён защитой")


def _post(client, *packets):
    response = client.post(STREAM, json={"events": packets})
    response.raise_for_status()
    return response.json()


def _stops(client, shift):
    response = client.get(f"{ORG}/events", params={"source": "stream-01", "status": "all"})
    response.raise_for_status()
    return [row for row in response.json()["data"] if row["shift"] == shift]


def test_closed_stop_runs_in_background_once(as_user, fake_model, assessment_worker):
    """Карточку впервые открывают после завершения разбора исполнителем."""
    client = as_user("sergey")
    shift = uuid4().hex
    model = fake_model(
        {
            "status": "proposed",
            "category": "failure",
            "explanation": "Сработала защита гидронасоса.",
            "evidence_ids": ["alarm"],
            "conflict": False,
        }
    )

    _post(client, start(shift), _stop(shift), _message(shift))
    assert _stops(client, shift) == []
    assert assessment_worker() == 0
    resumed = _resume(shift)
    assert _post(client, resumed) == {"accepted": 1, "duplicate": 0}
    assert _post(client, resumed) == {"accepted": 0, "duplicate": 1}
    [queued] = _stops(client, shift)
    assert queued["assessment"]["status"] == "running"
    model.generate.assert_not_called()

    assert assessment_worker() == 1
    [done] = _stops(client, shift)
    assert done["assessment"]["id"] == queued["assessment"]["id"]
    assert done["assessment"]["status"] == "proposed" and done["decision"] is None
    url = f"{ORG}/events/{done['id']}"
    card = client.get(url).json()
    assert card["assessment_history"] == [done["assessment"]]
    assert card["assessment"]["evidence_ids"] == ["alarm"]
    panel = client.post(url + "/assessments", params={"if_missing": True})
    assert panel.status_code == 200 and panel.json()["assessment_id"] == done["assessment"]["id"]

    late = _note(shift)
    _post(client, late)
    assert _post(client, late) == {"accepted": 0, "duplicate": 1}
    [saved] = client.get(url).json()["assessment_history"]
    assert saved["id"] == done["assessment"]["id"] and saved["stale"]
    assert assessment_worker() == 0
    model.generate.assert_called_once()


@pytest.mark.parametrize("record", [_message, _note], ids=["message", "note"])
def test_closed_stop_waits_for_first_overlapping_record(as_user, record):
    client = as_user("sergey")
    shift = uuid4().hex
    # Сигнал на правой границе [start, end) относится уже к работе станка.
    outside = event(shift, "message", record_id="after", time=END, message="Запуск")
    _post(client, start(shift), _stop(shift), _resume(shift), outside)
    [row] = _stops(client, shift)
    assert row["assessment"] is None

    _post(client, record(shift))
    [row] = _stops(client, shift)
    assert row["assessment"]["status"] == "running"


def test_sender_authorizes_only_stops_with_evidence_in_this_delivery(as_user):
    """Новое наблюдение в RUN не запускает анализ прежнего STOP той же смены."""
    gateway, master = as_user("alexey"), as_user("sergey")
    shift = uuid4().hex
    _post(gateway, start(shift), _stop(shift), _message(shift), _resume(shift))
    [stop] = _stops(master, shift)
    assert stop["assessment"] is None

    running = event(shift, "message", record_id="after", time=END, message="Станок запущен")
    assert _post(master, running, _message(shift)) == {"accepted": 1, "duplicate": 1}
    [same] = _stops(master, shift)
    assert same["assessment"] is None

    _post(master, _note(shift))
    [same] = _stops(master, shift)
    assert same["assessment"]["status"] == "running"


@pytest.mark.parametrize("reason", ["flag", "provider", "permission"])
def test_ingestion_remains_available_without_auto_analysis(as_user, monkeypatch, reason):
    client = as_user("sergey")
    sender = client
    if reason == "flag":
        monkeypatch.setenv("STREAM_AUTO_ASSESS", "false")
    elif reason == "provider":
        monkeypatch.delenv("OPENAI_API_KEY")
    else:
        # У технического администратора есть право импорта в этот источник.
        sender = as_user("alexey")

    shift = uuid4().hex
    assert _post(sender, start(shift), _stop(shift), _resume(shift), _message(shift)) == {"accepted": 4, "duplicate": 0}
    [row] = _stops(client, shift)
    assert row["assessment"] is None


@pytest.mark.parametrize("may_import_both", [True, False])
def test_batch_rechecks_each_machine_after_stop_locks(as_user, monkeypatch, may_import_both):
    """Ожидание блокировки может закончиться уже после отзыва части назначений мастера."""
    client = as_user("sergey")
    shift = uuid4().hex
    first = [start(shift), _stop(shift), _message(shift), _resume(shift)]
    second = [{**item, "row": {**item["row"], "machine_id": "TPA-01"}} for item in first]
    refresh = stream_routes.refresh_org_context
    checks = 0

    def refreshed(request, db, org_slug):
        nonlocal checks
        ctx = refresh(request, db, org_slug)
        checks += 1
        if checks == 1:
            return ctx
        grants = [Grant("master", "machine", ["TPA-01"])]
        if may_import_both:
            grants.append(Grant("admin", "organization", []))
        return replace(ctx, grants=grants)

    monkeypatch.setattr(stream_routes, "refresh_org_context", refreshed)
    response = client.post(STREAM, json={"events": first + second})
    if may_import_both:
        response.raise_for_status()
        assert response.json() == {"accepted": 8, "duplicate": 0}
        by_machine = {row["machine"]: row["assessment"] for row in _stops(client, shift)}
        assert by_machine["TPA-01"]["status"] == "running"
        assert by_machine["TPA-02"] is None
    else:
        assert response.status_code == 403
        assert _stops(client, shift) == []


def test_late_evidence_preserves_manual_decision_without_starting_analysis(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    _post(client, start(shift), _stop(shift), _resume(shift))
    [stop] = _stops(client, shift)
    url = f"{ORG}/events/{stop['id']}"
    decision = client.put(url + "/decision", json={"category": "failure", "expected_version": 0})
    decision.raise_for_status()
    _post(client, _note(shift))
    card = client.get(url).json()
    assert card["decision"]["id"] == decision.json()["decision"]["id"]
    assert card["review_status"] == "needs_review"
    assert card["assessment_history"] == []


def test_invalid_batch_rolls_back_the_stop_and_its_assessment(as_user, assessment_worker, fake_model):
    model = fake_model({})
    client = as_user("sergey")
    shift = uuid4().hex
    packets = [start(shift), _stop(shift), _message(shift), _resume(shift)]
    conflicting = event(shift, "message", record_id="alarm", time=ALARM, message="Другая запись")
    rejected = client.post(STREAM, json={"events": [*packets, conflicting]})
    assert rejected.status_code == 422 and rejected.json()["error"]["details"]["code"] == "conflict_existing_key"
    assert _stops(client, shift) == []
    assert assessment_worker() == 0
    model.generate.assert_not_called()

    assert _post(client, *packets) == {"accepted": 4, "duplicate": 0}
    [restored] = _stops(client, shift)
    assert restored["assessment"]["status"] == "running"
