"""Учебный путь H01–H04 на реальных данных PostgreSQL и проверка границ личной копии."""

from datetime import timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.db.models.accounts import Organization
from app.db.models.demo import DemoSession
from app.db.session import session_factory
from app.db.types import utcnow
from app.demo.tours.cleanup import purge_expired

TOURS = "/api/v1/demo/sessions"
ORG = "/api/v1/organizations/raduga-demo"


@pytest.fixture(autouse=True)
def clean_copies(database):
    """Личные копии теста не должны влиять на приёмку производственных смен в общей тестовой схеме."""
    with session_factory()() as db:
        previous = set(db.scalars(select(DemoSession.id)))
    yield
    with session_factory().begin() as db:
        for tour in db.scalars(select(DemoSession).where(DemoSession.id.not_in(previous))):
            tour.expires_at = utcnow() - timedelta(seconds=1)
        purge_expired(db)


def start(client, **params):
    response = client.post(TOURS, json={"tour": "s01", **params})
    response.raise_for_status()
    return response.json()


def test_guest_journey_is_private_and_checks_saved_revision(app_, as_user):
    guest, other = TestClient(app_), TestClient(app_)
    owner = as_user("sergey")
    source = {"source": "training-01"}
    event = next(e for e in owner.get(f"{ORG}/events", params=source).json()["data"] if e["record_id"] == "S01-D0")
    production = owner.get(f"{ORG}/events/{event['id']}").json()
    session, foreign = start(guest), start(other)
    base = f"{TOURS}/{session['id']}"
    target = f"{base}/workspace/events/{session['event_id']}"
    overview = f"{base}/workspace/shifts/{session['shift_id']}/analysis"
    assert different_sources(session, foreign)
    assert session["can_complete_step"]
    assert start(guest) == session
    assert other.get(base).status_code == 404
    assert other.get(target).status_code == 404
    assert guest.get("/api/v1/me").status_code == 401
    assert owner.get(f"{ORG}/events/{session['event_id']}").status_code == 404
    for wrong in (foreign["event_id"], event["id"]):
        assert guest.get(f"{base}/workspace/events/{wrong}").status_code == 404
        assert (
            guest.put(
                f"{base}/workspace/events/{wrong}/decision", json={"category": "other", "expected_version": 0}
            ).status_code
            == 404
        )
    stats = guest.get(overview).json()
    assert (stats["target_good"], stats["good"], stats["oee"], stats["stop_seconds"], stats["pending_events"]) == (
        1500,
        1368,
        0.76,
        3000,
        2,
    )
    assert stats["cycle_modes"] == {
        "status": "available",
        "method": "kmeans_1d_v1",
        "sample_size": 720,
        "fast": {"mean_s": 30, "count": 480},
        "slow": {"mean_s": 40, "count": 240},
    }
    assert stats["shortfall"] == 132
    assert stats["losses"] == {
        "max_units": 1800,
        "stops_units": 200,
        "slowdown_units": 160,
        "scrap_units": 72,
        "total_units": 432,
    }
    assert len(stats["slowdown_episodes"]) == 4
    first = stats["slowdown_episodes"][0]
    assert (first["ideal_cycle_s"], first["avg_duration_s"], first["cycles"]) == (30, 40, 60)
    assert (first["start"], first["end"]) == ("2026-11-01T08:43:30+05:00", "2026-11-01T09:23:30+05:00")
    assert {row["kind"] for row in guest.get(target).json()["evidence"]} == {"master_note", "controller_message"}
    decision = {"category": "failure", "expected_version": 0}
    assert guest.put(target + "/decision", json=decision).status_code == 409
    assert guest.post(base + "/steps/3/complete").status_code == 409
    for step in (1, 2):
        assert guest.post(base + f"/steps/{step}/complete").json()["completed_steps"] == step
    assert guest.post(base + "/steps/3/complete", json={"decision_revision": 1}).status_code == 409
    assert not guest.get(base).json()["can_complete_step"]
    headers = {"Idempotency-Key": "manual-s01"}
    saved = guest.put(target + "/decision", json=decision, headers=headers)
    saved.raise_for_status()
    assert saved.json()["decision"]["author"] == "Учебный мастер"
    assert guest.get(base).json()["can_complete_step"]
    assert guest.put(target + "/decision", json=decision, headers=headers).json()["replayed"]
    assert guest.put(target + "/decision", json=decision).status_code == 409
    assert guest.post(base + "/steps/3/complete", json={"decision_revision": 2}).status_code == 409
    for _ in range(2):
        assert guest.post(base + "/steps/3/complete", json={"decision_revision": 1}).json()["current_step"] == 4
    assert guest.post(base + "/exit").json()["screen"] == "help"
    assert start(guest)["completed_steps"] == 3
    assert guest.post(base + "/steps/4/complete").json()["completed"]
    assert not guest.get(base).json()["can_complete_step"]
    assert guest.put(target + "/decision", json=decision, headers=headers).json()["replayed"]
    assert guest.put(target + "/decision", json={**decision, "category": "other"}, headers=headers).status_code == 409
    assert guest.put(target + "/decision", json={**decision, "expected_version": 1}).status_code == 409
    assert guest.get(overview).json() == {**stats, "pending_events": 1}
    assert owner.get(f"{ORG}/events/{event['id']}").json() == production


def different_sources(first, second):
    return all(first[k] != second[k] for k in ("id", "source_id", "shift_id", "event_id"))


def test_member_resume_restart_expiry_and_cleanup(as_user):
    reader = as_user("dmitry")
    home = next(
        s
        for s in reader.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
        if s["external_id"] == "S01"
    )
    params = {"organization": "raduga-demo", "return_shift_id": home["id"]}
    session = start(reader, **params)
    assert as_user("sergey").get(f"{TOURS}/{session['id']}").status_code == 404
    assert start(as_user("dmitry"), **params)["id"] == session["id"]
    assert reader.post(f"{TOURS}/{session['id']}/exit").json() == {
        "screen": "shift",
        "organization": "raduga-demo",
        "shift_id": home["id"],
    }
    new = start(reader, restart_from=session["id"], **params)
    assert different_sources(new, session)
    assert start(reader, restart_from=session["id"], **params)["id"] == new["id"]
    assert reader.get(f"{TOURS}/{session['id']}").status_code == 404
    with session_factory().begin() as db:
        row = db.get(DemoSession, new["id"])
        org_id = row.workspace_id
        row.expires_at = utcnow() - timedelta(seconds=1)
    assert reader.get(f"{TOURS}/{new['id']}").status_code == 404
    with session_factory().begin() as db:
        assert new["id"] in purge_expired(db)
        assert not purge_expired(db)
        assert db.get(Organization, org_id) is None
    assert reader.get(f"{ORG}/shifts/{home['id']}/analysis").status_code == 200


@pytest.mark.parametrize("failure", ["missing", "after_import"])
def test_invalid_fixture_rolls_back_private_tenant(app_, monkeypatch, tmp_path, failure):
    from app.demo.tours import datasets, workspace

    if failure == "missing":
        monkeypatch.setattr(datasets, "PARTICIPANT_DIR", tmp_path)
    else:
        committed = workspace.ingestion.commit_batch

        def fail_after_import(*args):
            committed(*args)
            raise datasets.DatasetUnavailable("Учебная копия не прошла заключительную проверку.")

        monkeypatch.setattr(workspace.ingestion, "commit_batch", fail_after_import)
    client = TestClient(app_)
    with session_factory()() as db:
        before = db.scalar(select(func.count()).select_from(Organization))
    response = client.post(TOURS, json={"tour": "s01"})
    assert response.status_code == 503
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(Organization)) == before


def test_two_tabs_resume_and_revoked_member_returns_to_organization_picker(as_user):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from app.db.models.accounts import Membership, User

    tabs = [as_user("anna"), as_user("anna")]
    barrier = Barrier(2)

    def enter(tab):
        barrier.wait(timeout=8)
        return tab.post(TOURS, json={"tour": "s01", "organization": "raduga-demo"})

    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(enter, tabs))
    assert sorted(r.status_code for r in responses) == [200, 201]
    sid = responses[0].json()["id"]
    assert responses[1].json()["id"] == sid
    url = f"{TOURS}/{sid}"
    with session_factory().begin() as db:
        member = db.scalars(
            select(Membership)
            .join(User, Membership.user_id == User.id)
            .join(Organization, Membership.organization_id == Organization.id)
            .where(User.username == "anna", Organization.slug == "raduga-demo")
        ).one()
        mid = member.id
        member.status = "disabled"
    try:
        assert tabs[0].get(url).status_code == 404
        assert tabs[0].post(url + "/steps/1/complete").status_code == 404
        assert tabs[0].post(url + "/exit").json()["screen"] == "organizations"
    finally:
        with session_factory().begin() as db:
            db.get(Membership, mid).status = "active"


def test_shared_jury_login_keeps_browsers_independent(app_, monkeypatch):
    from app.accounts.demo_accounts import ROLE_SWITCH_ORG
    from app.demo.seed import seed_role_switch

    monkeypatch.setenv("DEMO_MODE", "on")
    seed_role_switch()
    first, second = TestClient(app_), TestClient(app_)
    for browser in (first, second):
        browser.post("/api/v1/demo/session", json={"role": "master"}).raise_for_status()
    a, b = [start(c, organization=ROLE_SWITCH_ORG) for c in (first, second)]
    assert different_sources(a, b)
    assert first.get(f"{TOURS}/{b['id']}").status_code == 404
    assert second.get(f"{TOURS}/{a['id']}").status_code == 404


def test_guest_capacity_preserves_resume_and_restart(app_, monkeypatch):
    from app.demo.tours import sessions

    monkeypatch.setattr(sessions, "MAX_GUEST_SESSIONS", 1)
    guest, waiting = TestClient(app_), TestClient(app_)
    first = start(guest)
    assert start(guest)["id"] == first["id"]
    full = waiting.post(TOURS, json={"tour": "s01"})
    assert full.status_code == 429 and full.json()["error"]["code"] == "demo_capacity"
    replacement = start(guest, restart_from=first["id"])
    assert start(guest)["id"] == replacement["id"] != first["id"]


@pytest.mark.parametrize("guest", [True, False])
def test_s10_has_private_progress_gap_and_conflicting_evidence(guest, app_, as_user):
    browser = TestClient(app_) if guest else as_user("sergey")
    origin = {} if guest else {"organization": "raduga-demo"}
    first = start(browser, **origin)
    first_url = f"{TOURS}/{first['id']}"
    browser.post(first_url + "/steps/1/complete").raise_for_status()
    second = start(browser, tour="s10", **origin)
    assert second["tour"] == "s10" and len(second["steps"]) == 3
    assert different_sources(first, second)
    assert start(browser, **origin)["completed_steps"] == 1
    assert start(browser, tour="s10", **origin) == second
    url = f"{TOURS}/{second['id']}"
    analysis = f"{url}/workspace/shifts/{second['shift_id']}/analysis"
    card = f"{url}/workspace/events/{second['event_id']}"
    stats = browser.get(analysis).json()
    assert stats["machine"] == "TPA-02"
    assert stats["quality_scope"] == "observed_cycles_only" and stats["observed_good"] == 2757
    assert stats["good"] is None and stats["oee"] is None and stats["fulfillment"] is None
    assert stats["shortfall"] is None and stats["losses"] is None
    assert stats["no_signal_seconds"] == 6000 and stats["coverage"] == pytest.approx(7 / 9)
    assert stats["stop_seconds"] == 38 * 60 and "no_signal" in stats["incomplete_reasons"]
    gap = stats["signal_gap"]
    assert (gap["filename"], gap["payload"]["record_id"], gap["payload"]["state"]) == (
        "states.csv",
        "S10-G",
        "NO_SIGNAL",
    )
    event = browser.get(card).json()
    assert event["record_id"] == "S10-D2"
    assert {e["record_id"] for e in event["evidence"]} == {"S10-A2", "S10-N2"}
    assert not event["permissions"]["decide"]
    assert browser.get(f"{first_url}/workspace/events/{second['event_id']}").status_code == 404
    assert browser.get(f"{url}/workspace/shifts/{first['shift_id']}/analysis").status_code == 404
    for step in (1, 2):
        browser.post(f"{url}/steps/{step}/complete").raise_for_status()
    assert browser.put(card + "/decision", json={"category": "failure", "expected_version": 0}).status_code == 403
    for answer in ({}, {"quality_scope": "whole_shift"}):
        assert browser.post(url + "/steps/3/complete", json=answer).status_code == 409
    for _ in range(2):
        result = browser.post(url + "/steps/3/complete", json={"quality_scope": "observed_cycles_only"}).json()
        assert result["completed"] and not result["can_complete_step"]
    assert browser.post(url + "/steps/4/complete").status_code == 404
    assert browser.post(url + "/exit").json()["screen"] == "help"
    assert start(browser, tour="s10", **origin)["completed"]
    assert browser.post(TOURS, json={"tour": "s10", "restart_from": first["id"], **origin}).status_code == 404
    replacement = start(browser, tour="s10", restart_from=second["id"], **origin)
    assert replacement["completed_steps"] == 0 and browser.get(url).status_code == 404
    assert browser.get(first_url).json()["completed_steps"] == 1


def test_s10_damaged_dataset_preserves_guest_session(app_, monkeypatch):
    from app.demo.tours import datasets

    guest = TestClient(app_)
    s01 = start(guest)
    s10 = start(guest, tour="s10")
    original_files = datasets.files

    def modified_set(dataset):
        files = original_files(dataset)
        name, data = files[0]
        return [(name, data.replace(b"3650", b"3600")), *files[1:]]

    monkeypatch.setattr(datasets, "files", modified_set)
    failed = guest.post(TOURS, json={"tour": "s10", "restart_from": s10["id"]})
    assert failed.status_code == 503 and failed.json()["error"]["code"] == "demo_dataset_unavailable"
    assert failed.json()["request_id"] == failed.headers["X-Request-ID"]
    assert start(guest, tour="s10") == s10
    assert start(guest) == s01


def test_days21_forecast_precedes_target_fact_and_keeps_private_progress(app_, monkeypatch):
    from app.demo.tours import forecast_example

    guest, other = TestClient(app_), TestClient(app_)
    prior = start(guest, tour="s10")
    session = start(guest, tour="days21")
    url = f"{TOURS}/{session['id']}"
    example = url + "/forecast-example"
    assert session["shift_id"] is None and session["event_id"] is None
    assert session["source_id"] != prior["source_id"] and len(session["steps"]) == 4
    assert other.get(example).status_code == 404
    assert guest.get(f"{TOURS}/{prior['id']}/forecast-example").status_code == 404
    assert guest.get(f"{url}/workspace/events/{prior['event_id']}").status_code == 404
    assert guest.get(f"{url}/workspace/shifts/{prior['shift_id']}/analysis").status_code == 404
    assert guest.get(example + "?step=5").status_code == 422
    assert guest.post(url + "/steps/2/complete").status_code == 409
    first = guest.get(example).json()
    assert first["conditions"]["days"] == 21 and first["history"] == []
    assert first["forecast"] is None and first["evaluation"] is None
    guest.post(url + "/steps/1/complete").raise_for_status()
    history = guest.get(example).json()
    assert len(history["history"]) == 20 and history["forecast"] is None
    guest.post(url + "/steps/2/complete").raise_for_status()
    issued = guest.get(example).json()
    assert issued["forecast"]["target_shift"] == "D21" and issued["evaluation"] is None
    assert guest.get(example + "?step=4").status_code == 409
    assert guest.post(url + "/exit").json()["screen"] == "help"
    assert start(guest, tour="days21")["current_step"] == 3
    with monkeypatch.context() as m:
        m.setattr(forecast_example, "example_for_step", lambda step: {**issued, "forecast": None})
        failure = guest.post(url + "/steps/3/complete")
        assert failure.status_code == 503 and failure.json()["error"]["code"] == "demo_dataset_unavailable"
    assert guest.get(url).json()["completed_steps"] == 2
    for _ in range(2):
        assert guest.post(url + "/steps/3/complete").json()["current_step"] == 4
    verified = guest.get(example).json()
    assert verified["forecast"] == issued["forecast"]
    assert verified["evaluation"]["actual_good"] >= 0
    assert guest.get(example + "?step=3").json() == issued
    assert guest.post(url + "/steps/4/complete").json()["completed"]
    replacement = start(guest, tour="days21", restart_from=session["id"])
    assert replacement["current_step"] == 1
    assert guest.get(example).status_code == 404
    assert guest.get(f"{TOURS}/{replacement['id']}/forecast-example").json() == first
