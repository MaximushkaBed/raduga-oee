"""Кнопка «ИИ объясняет» на сводке дня, смене и аналитике: права, снимок для модели и проверка ответа."""

import json

import pytest

from app.accounts.auth import OrgContext

ORG = "/api/v1/organizations/raduga-demo"
SOURCE = {"source": "training-01"}
DAY = {**SOURCE, "date": "2026-11-01"}
TEXT = "На первом станке задание не выполнено из-за остановок. Остановки ещё ждут разбора мастера."


def _shift_ids(client) -> dict[str, str]:
    rows = client.get(f"{ORG}/shifts", params=SOURCE).json()["data"]
    return {row["external_id"]: row["id"] for row in rows}


def _deny_ai(monkeypatch, machine: str | None = None) -> None:
    """Снять ai.ask на станке (или на всех): в демо-ролях чтение и консультация всегда идут вместе."""
    original = OrgContext.can

    def can(self, permission, machine_external_id=None):
        if permission == "ai.ask" and machine in (None, machine_external_id):
            return False
        return original(self, permission, machine_external_id)

    monkeypatch.setattr(OrgContext, "can", can)


def _first_offered(action: str):
    """Ответ фейковой модели: первая проверка нужного вида из перечня, который ей передал сервер."""

    def answer(payload):
        check = next(c for c in payload["checks"] if c["action"] == action)
        return {"explanation": TEXT, "checks": [check]}

    return answer


# ---------------------------------------------------------------------------------------------------
# Сводка дня
# ---------------------------------------------------------------------------------------------------


def test_day_explanation_links_check_to_shift_of_the_day(as_user, fake_model):
    client = as_user("anna")
    ids = _shift_ids(client)
    model = fake_model({"explanation": TEXT, "checks": [{"action": "stops", "ref": "TPA-01/S01"}]})
    response = client.post(f"{ORG}/overview/explanation", params=DAY)
    response.raise_for_status()
    report = response.json()
    check = report["checks"][0]
    assert (report["kind"], report["explanation"], report["machines"], report["shifts_considered"]) == (
        "day",
        TEXT,
        ["TPA-01", "TPA-02"],
        2,
    )
    assert (check["action"], check["shift"], check["shift_id"], check["machine"]) == (
        "stops",
        "S01",
        ids["S01"],
        "TPA-01",
    )
    # Основание — числа сводки дня, а не модели.
    overview = client.get(f"{ORG}/overview", params=DAY).json()
    s01 = next(r for r in overview["machines"] if r["shift"] == "S01")
    assert check["basis"]["stop_seconds"] == s01["stop_seconds"] == 3000
    assert check["basis"]["pending_events"] == s01["pending_events"]
    payload = model.generate.call_args.kwargs["payload"]
    assert set(payload["shifts"]) == {"TPA-01/S01", "TPA-02/S02"}
    assert payload["totals"]["downtime_machine_seconds"] == 6000
    assert {"action": "stops", "ref": "TPA-01/S01"} in payload["checks"]
    # Внутренние идентификаторы смен модели не передаются.
    assert ids["S01"] not in json.dumps(payload)


def test_day_snapshot_takes_only_machines_with_ai_ask(as_user, fake_model, monkeypatch):
    _deny_ai(monkeypatch, "TPA-02")
    model = fake_model({"explanation": TEXT, "checks": [{"action": "timeline", "ref": "TPA-02/S02"}]})
    response = as_user("anna").post(f"{ORG}/overview/explanation", params=DAY)
    assert response.status_code == 502 and response.json()["error"]["code"] == "invalid_output"
    payload = model.generate.call_args.kwargs["payload"]
    assert set(payload["shifts"]) == {"TPA-01/S01"}
    assert payload["totals"]["machines"] == 1


def test_day_without_ai_ask_or_production_read_never_reaches_model(as_user, fake_model, monkeypatch):
    model = fake_model({})
    assert as_user("alexey").post(f"{ORG}/overview/explanation", params=DAY).status_code == 403
    assert (
        as_user("anna").post(f"{ORG}/overview/explanation".replace("raduga-demo", "org-b"), params=DAY).status_code
        == 404
    )
    _deny_ai(monkeypatch)
    response = as_user("anna").post(f"{ORG}/overview/explanation", params=DAY)
    assert response.status_code == 403 and response.json()["error"]["code"] == "forbidden"
    model.generate.assert_not_called()


@pytest.mark.parametrize(
    "answer",
    [
        {"explanation": "Задание выполнено на 95 процентов.", "checks": [{"action": "stops", "ref": "TPA-01/S01"}]},
        {"explanation": TEXT, "checks": [{"action": "signal", "ref": "TPA-01/S01"}]},  # связь не пропадала
        {"explanation": TEXT, "checks": [{"action": "stops", "ref": "TPA-01/S99"}]},
        {"explanation": TEXT, "checks": []},
        {"explanation": TEXT, "checks": [{"action": "stops", "ref": "TPA-01/S01"}] * 2},
    ],
)
def test_day_rejects_digits_and_checks_outside_snapshot(as_user, fake_model, answer):
    fake_model(answer)
    response = as_user("anna").post(f"{ORG}/overview/explanation", params=DAY)
    assert response.status_code == 502 and response.json()["error"]["code"] == "invalid_output"


def test_without_key_returns_not_configured_and_capabilities_say_so(as_user, monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    client = as_user("anna")
    assert client.get(f"{ORG}/capabilities").json()["ai"] == {"configured": False}
    for path, params in (
        (f"{ORG}/overview/explanation", DAY),
        (f"{ORG}/analytics/explanation", SOURCE),
        (f"{ORG}/shifts/{_shift_ids(client)['S01']}/explanation", {}),
    ):
        response = client.post(path, params=params)
        assert response.status_code == 503 and response.json()["error"]["code"] == "not_configured"
    monkeypatch.setenv("OPENAI_API_KEY", "test-key")
    assert client.get(f"{ORG}/capabilities").json()["ai"] == {"configured": True}


# ---------------------------------------------------------------------------------------------------
# Смена
# ---------------------------------------------------------------------------------------------------


def test_shift_explanation_links_slowdown_episode(as_user, fake_model):
    client = as_user("anna")
    s01 = _shift_ids(client)["S01"]
    model = fake_model(
        {"explanation": TEXT, "checks": [{"action": "episode", "ref": "E2"}, {"action": "stops", "ref": "shift"}]}
    )
    response = client.post(f"{ORG}/shifts/{s01}/explanation", params=SOURCE)
    response.raise_for_status()
    report = response.json()
    episode, stops = report["checks"]
    analysis = client.get(f"{ORG}/shifts/{s01}/analysis").json()
    second = next(ep for ep in analysis["episodes"] if ep["index"] == 2)
    assert (episode["action"], episode["episode"], episode["shift_id"]) == ("episode", 2, s01)
    assert episode["basis"]["loss_seconds"] == second["loss_seconds"]
    assert (stops["action"], stops["episode"], stops["basis"]["stop_seconds"]) == (
        "stops",
        None,
        analysis["metrics"]["stop_seconds"],
    )
    payload = model.generate.call_args.kwargs["payload"]
    assert payload["shift"] == "S01" and len(payload["stops"]) == len(analysis["events"])
    assert {"action": "episode", "ref": "E2"} in payload["checks"]
    # Тексты сотрудников (комментарии решений, заметки) в запрос не попадают.
    assert "comment" not in json.dumps(payload)


def test_shift_rights_out_of_scope_404_and_no_ai_ask_403(as_user, fake_model, monkeypatch):
    model = fake_model({})
    ids = _shift_ids(as_user("anna"))
    assert as_user("dmitry").post(f"{ORG}/shifts/{ids['S02']}/explanation").status_code == 404
    assert as_user("dmitry").post(f"{ORG}/shifts/missing/explanation").status_code == 404
    _deny_ai(monkeypatch, "TPA-01")
    assert as_user("dmitry").post(f"{ORG}/shifts/{ids['S01']}/explanation").status_code == 403
    model.generate.assert_not_called()


# ---------------------------------------------------------------------------------------------------
# Аналитика
# ---------------------------------------------------------------------------------------------------


def test_analytics_cause_opens_latest_shift_with_that_cause(as_user, fake_model):
    client = as_user("anna")
    model = fake_model(_first_offered("cause"))
    response = client.post(f"{ORG}/analytics/explanation", params=SOURCE)
    response.raise_for_status()
    check = response.json()["checks"][0]
    board = client.get(f"{ORG}/analytics/dashboard", params=SOURCE).json()
    origin, category = check["ref"].split(":")
    item = next(i for i in board["pareto"]["items"] if (i["origin"], i["category"]) == (origin, category))
    assert check["shift_id"] == item["shift_ids"][-1]
    assert check["basis"]["seconds"] == item["seconds"] and check["basis"]["shifts"] == len(item["shift_ids"])
    payload = model.generate.call_args.kwargs["payload"]
    assert payload["totals"]["stop_seconds"] == board["totals"]["stop_seconds"]
    assert {card["machine"] for card in payload["machines"]} == {"TPA-01", "TPA-02"}


def test_analytics_finding_check(as_user, fake_model):
    fake_model(_first_offered("finding"))
    response = as_user("anna").post(f"{ORG}/analytics/explanation", params={**SOURCE, "machine": "TPA-02"})
    response.raise_for_status()
    report = response.json()
    assert report["machines"] == ["TPA-02"]
    assert report["checks"][0]["machine"] == "TPA-02" and report["checks"][0]["action"] == "finding"


def test_analytics_scope_and_rights(as_user, fake_model, monkeypatch):
    model = fake_model(_first_offered("cause"))
    dmitry = as_user("dmitry")
    assert dmitry.post(f"{ORG}/analytics/explanation", params={**SOURCE, "machine": "TPA-02"}).status_code == 404
    assert dmitry.post(f"{ORG}/analytics/explanation", params={"source": "no-such-source"}).status_code == 404
    response = dmitry.post(f"{ORG}/analytics/explanation", params=SOURCE)
    response.raise_for_status()
    assert response.json()["machines"] == ["TPA-01"]
    assert {card["machine"] for card in model.generate.call_args.kwargs["payload"]["machines"]} == {"TPA-01"}
    model.generate.reset_mock()
    _deny_ai(monkeypatch, "TPA-02")
    anna = as_user("anna")
    assert anna.post(f"{ORG}/analytics/explanation", params={**SOURCE, "machine": "TPA-02"}).status_code == 403
    anna.post(f"{ORG}/analytics/explanation", params=SOURCE).raise_for_status()
    assert {card["machine"] for card in model.generate.call_args.kwargs["payload"]["machines"]} == {"TPA-01"}
