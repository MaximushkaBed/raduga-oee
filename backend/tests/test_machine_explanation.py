"""Пояснение станка опирается на разрешённые смены, шаг проверки ведёт к реальным данным."""

import pytest

ORG = "/api/v1/organizations/raduga-demo"
PATH = f"{ORG}/machines/TPA-02/explanation"
SOURCE = {"source": "training-01"}
SUMMARY = "Остановки повторяются к концу смены. В последней смене часть времени нет связи."


def test_explanation_uses_machine_facts_and_links_a_possible_check(as_user, fake_model):
    model = fake_model({"explanation": SUMMARY, "checks": [{"action": "signal", "shift": "S10"}]})
    client = as_user("irina")
    shifts = client.get(f"{ORG}/shifts", params={**SOURCE, "machine": "TPA-02"}).json()["data"]
    s10 = next(row for row in shifts if row["external_id"] == "S10")
    response = client.post(PATH, params=SOURCE)
    response.raise_for_status()
    report = response.json()
    assert report["checks"][0].pop("basis") == {
        "open": False,
        "complete": False,
        "good": 2757,
        "target_good": 3650,
        "rejected": 79,
        "stop_seconds": 2280,
        "no_signal_seconds": 6000,
        "pending_events": 2,
    }
    assert report == {
        "explanation": SUMMARY,
        "checks": [{"action": "signal", "shift": "S10", "shift_id": s10["id"]}],
        "shifts_considered": 5,
        "model": "fixture",
    }
    payload = model.generate.call_args.kwargs["payload"]
    assert set(payload["shifts"]) == {"S02", "S04", "S06", "S08", "S10"}
    assert payload["shifts"]["S10"]["no_signal_seconds"] == 6000
    assert payload["shifts"]["S10"]["oee"] is None
    assert "signal" not in payload["shifts"]["S08"]["checks"]
    stop = next(f for f in payload["findings"] if f["state"] == "STOP")
    assert (stop["from_hour"], stop["to_hour"], round(stop["share"] * 100)) == (6, 7, 63)


@pytest.mark.parametrize(
    "check",
    [{"action": "stops", "shift": "S01"}, {"action": "signal", "shift": "S08"}, {"action": "repair", "shift": "S10"}],
)
def test_rejects_unknown_shift_or_unsupported_check(as_user, fake_model, check):
    fake_model({"explanation": SUMMARY, "checks": [check]})
    response = as_user("irina").post(PATH, params=SOURCE)
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "invalid_output"


def test_out_of_scope_machine_and_organization_never_reach_model(as_user, fake_model):
    model = fake_model({})
    client = as_user("dmitry")
    for path in (PATH, PATH.replace("TPA-02", "missing"), PATH.replace("raduga-demo", "org-b")):
        assert client.post(path, params=SOURCE).status_code == 404
    model.generate.assert_not_called()


def test_latest_window_uses_only_selected_source_and_does_not_load_cycles(as_user, fake_model, monkeypatch):
    from app.db.crud import shifts
    from app.reporting import machine_explanation

    monkeypatch.setattr(machine_explanation, "HISTORY_LIMIT", 2)
    monkeypatch.setattr(shifts, "cycles_for_shift", lambda *_: pytest.fail("Не нужны индивидуальные циклы"))
    model = fake_model({"explanation": SUMMARY, "checks": [{"action": "output", "shift": "S08"}]})
    response = as_user("irina").post(PATH, params=SOURCE)
    response.raise_for_status()
    assert response.json()["shifts_considered"] == 2
    assert list(model.generate.call_args.kwargs["payload"]["shifts"]) == ["S08", "S10"]


def test_empty_source_never_calls_model(as_user, fake_model):
    from uuid import uuid4

    from sqlalchemy import select

    from app.db.models.accounts import Organization
    from app.db.models.sources import DataSource
    from app.db.session import session_factory

    slug = "empty-" + uuid4().hex
    with session_factory().begin() as db:
        org = db.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        source = DataSource(organization_id=org.id, slug=slug, kind="import", title="Пустой источник")
        db.add(source)
    try:
        model = fake_model({})
        response = as_user("irina").post(PATH, params={"source": slug})
        assert response.status_code == 409 and response.json()["error"]["code"] == "no_shift_history"
        model.generate.assert_not_called()
    finally:
        with session_factory().begin() as db:
            db.delete(db.get(DataSource, source.id))
