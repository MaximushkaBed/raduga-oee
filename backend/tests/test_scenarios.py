"""Сценарии, генератор, прогноз и проверка (acceptance S02–S12, D12)."""

import hashlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

import pytest
from sqlalchemy import select

from app.core.config import CONTRACTS_DIR
from app.db import session as dbmod
from app.db.models.forecasts import ForecastEvaluation
from app.db.models.shifts import Shift
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import RawRecord
from app.forecasts.reconcile import reconcile_legacy
from app.llm.port import ModelError
from app.simulation import emulator, generator

ORG = "/api/v1/organizations/raduga-demo"


def _draft(c, days=6, name="Тест замедления", description="Цикл растёт, бывают задержки сырья."):
    r = c.post(
        f"{ORG}/scenario-drafts",
        json={"name": name, "machine_id": "TPA-01", "duration_days": days, "description": description},
    )
    assert r.status_code == 201, r.text
    return r.json()


def _patch(c, d, **changes):
    r = c.patch(f"{ORG}/scenario-drafts/{d['id']}", json={"expected_revision": d["revision"], **changes})
    assert r.status_code == 200, r.text
    return r.json()


def _publish_and_run(c, d, seed=42, speed=5000):
    v = c.post(f"{ORG}/scenario-drafts/{d['id']}/publish")
    assert v.status_code == 201, v.text
    r = c.post(f"{ORG}/scenarios/{v.json()['version_id']}/runs", json={"speed": speed, "seed": seed})
    assert r.status_code == 201, r.text
    return r.json()


def _advance(run_id, target=None, step=None):
    s = dbmod.session_factory()()
    run = s.get(SimulationRun, run_id)
    target = target or run.virtual_end
    if step:
        t = run.virtual_now
        while t < target:
            t = min(t + step, target)
            emulator.advance(s, run, t)
            s.commit()
    else:
        emulator.advance(s, run, target)
        s.commit()
    s.close()


def test_draft_without_model_is_honest_and_manual_edit_works(as_user):
    c = as_user("sergey")
    d = _draft(c)
    assert d["spec"]["baseline"] == {"ideal_cycle_s": 30.0, "active_cavities": 2, "target_good": 1500}
    assert d["validation"]["ok"] is True
    g = c.post(f"{ORG}/scenario-drafts/{d['id']}/generate").json()
    assert g["ai_error"] and g["effects_origin"] == "manual" and g["spec"]["effects"]["cycle_multiplier_end"] == 1.0
    d2 = _patch(c, g, effects={"cycle_multiplier_end": 1.25, "raw_material_delays": True})
    assert d2["spec"]["effects"]["cycle_multiplier_end"] == 1.25 and d2["validation"]["ok"]


def test_llm_effects_and_invalid_conditions_block_launch(as_user, fake_model):
    c = as_user("sergey")
    d = _draft(c)
    fake_model(
        {
            "stop_profile": "changeover",
            "cycle_multiplier_end": 1.2,
            "reject_rate": 0.05,
            "raw_material_delays": True,
            "signal_gaps": False,
            "explanation": "Цикл к концу вырастет на 20%, будут задержки сырья.",
        }
    )
    g = c.post(f"{ORG}/scenario-drafts/{d['id']}/generate").json()
    assert g["effects_origin"] == "ai" and g["spec"]["effects"]["cycle_multiplier_end"] == 1.2 and g["ai_explanation"]
    assert g["spec"]["effects"]["stop_profile"] == "changeover"
    fake_model(
        {
            "stop_profile": "mixed",
            "cycle_multiplier_end": 7,
            "reject_rate": 0.05,
            "raw_material_delays": False,
            "signal_gaps": False,
            "explanation": "x",
        }
    )
    bad = c.post(f"{ORG}/scenario-drafts/{d['id']}/generate").json()
    assert not bad["validation"]["ok"] and bad["validation"]["errors"][0]["field"] == "effects.cycle_multiplier_end"
    pub = c.post(f"{ORG}/scenario-drafts/{d['id']}/publish")
    assert pub.status_code == 422 and pub.json()["error"]["code"] == "scenario_invalid"
    assert (
        c.get(f"{ORG}/scenario-drafts/{d['id']}").json()["spec"]["effects"]["cycle_multiplier_end"] == 7
    )  # черновик сохранён


def test_suggest_changes_conditions_only_when_model_offers_an_alternative(as_user, fake_model):
    c = as_user("sergey")
    draft = _draft(c)
    url = f"{ORG}/scenario-drafts/{draft['id']}/generate"
    seen = []

    def reply(payload):
        seen.append(payload["intent"])
        return {
            **payload["current_effects"],
            "stop_profile": "short_failures",
            "explanation": "Несколько коротких отказов.",
        }

    fake_model(reply)
    alternative = c.post(url, params={"intent": "suggest"}).json()
    assert alternative["spec"]["effects"]["stop_profile"] == "short_failures"
    assert alternative["validation"]["ok"] and alternative["ai_error"] is None
    duplicate = c.post(url, params={"intent": "suggest"}).json()
    assert duplicate["spec"] == alternative["spec"] and duplicate["ai_error"]
    assert duplicate["versions"] == [] and seen == ["suggest", "suggest"]
    ordinary = c.post(url).json()
    assert ordinary["ai_error"] is None and seen[-1] == "interpret"


def test_invalid_ai_profile_keeps_manual_conditions(as_user, fake_model):
    c = as_user("sergey")
    draft = _patch(c, _draft(c), effects={"stop_profile": "none"})
    fake_model({**draft["spec"]["effects"], "stop_profile": "invented", "explanation": "Ответ."})
    response = c.post(f"{ORG}/scenario-drafts/{draft['id']}/generate")
    response.raise_for_status()
    saved = response.json()
    assert saved["ai_error"] and saved["effects_origin"] == "manual"
    assert saved["spec"] == draft["spec"] and saved["revision"] == draft["revision"] + 1


@pytest.mark.parametrize("provider_fails", [False, True])
def test_edit_during_generation_preserves_newer_revision(as_user, fake_model, provider_fails):
    """И ответ, и ошибка провайдера относятся к снимку до правки из другой вкладки."""
    first, second = as_user("sergey"), as_user("sergey")
    draft = _draft(first, days=6)
    url = f"{ORG}/scenario-drafts/{draft['id']}"

    pool = dbmod.engine().pool
    connections_before_request = pool.checkedout()

    def reply(payload):
        # Запрос к модели не должен удерживать соединение запроса FastAPI.
        assert pool.checkedout() == connections_before_request
        assert payload["duration_days"] == 6
        _patch(second, draft, duration_days=12)
        if provider_fails:
            raise ModelError("connection_error", "Связь с моделью прервалась.")
        return {**payload["current_effects"], "cycle_multiplier_end": 1.5, "explanation": "Замедление."}

    fake_model(reply)
    response = first.post(f"{url}/generate")
    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "version_conflict" and error["details"]["current_revision"] == draft["revision"] + 1
    saved = second.get(url).json()
    assert saved["spec"]["duration_days"] == 12 and saved["revision"] == draft["revision"] + 1
    assert saved["effects_origin"] == "manual" and saved["ai_error"] is None


def test_logout_during_generation_discards_model_reply(as_user, fake_model):
    client = as_user("sergey")
    draft = _draft(client)
    url = f"{ORG}/scenario-drafts/{draft['id']}"

    def reply(payload):
        client.post("/api/v1/auth/logout").raise_for_status()
        return {**payload["current_effects"], "explanation": "Запрос завершился после выхода."}

    fake_model(reply)
    response = client.post(f"{url}/generate")
    assert response.status_code == 401 and response.json()["error"]["code"] == "session_expired"
    assert as_user("sergey").get(url).json() == draft


def test_parallel_edits_to_same_draft(as_user):
    clients = [as_user("sergey"), as_user("sergey")]
    draft = _draft(clients[0])
    url = f"{ORG}/scenario-drafts/{draft['id']}"
    start = Barrier(2)

    def edit(index):
        start.wait(timeout=10)
        return clients[index].patch(url, json={"expected_revision": draft["revision"], "duration_days": 8 + index})

    with ThreadPoolExecutor(2) as workers:
        responses = list(workers.map(edit, range(2)))
    assert sorted(r.status_code for r in responses) == [200, 409]
    saved = clients[0].get(url).json()
    winner = next(r.json() for r in responses if r.status_code == 200)
    assert saved == winner and saved["revision"] == draft["revision"] + 1


def test_capacity_and_schedule_validation(as_user):
    c = as_user("sergey")
    d = _draft(c)
    over = _patch(c, d, baseline={"target_good": 5000})
    assert any("теоретического максимума смены 1800" in e["message"] for e in over["validation"]["errors"])
    br = _patch(c, over, baseline={"target_good": 1500}, schedule={"break_offset_minutes": 470, "break_minutes": 30})
    assert any(e["field"] == "schedule.break_offset_minutes" for e in br["validation"]["errors"])


def test_new_version_keeps_old_one(as_user):
    c = as_user("sergey")
    d = _draft(c, days=3)
    v1 = c.post(f"{ORG}/scenario-drafts/{d['id']}/publish").json()
    d = c.get(f"{ORG}/scenario-drafts/{d['id']}").json()
    d = _patch(c, d, effects={"reject_rate": 0.1})
    v2 = c.post(f"{ORG}/scenario-drafts/{d['id']}/publish").json()
    assert (v1["version"], v2["version"]) == (1, 2)
    s = dbmod.session_factory()()
    assert s.get(ScenarioVersion, v1["version_id"]).spec["effects"]["reject_rate"] == 0.05
    s.close()


def test_same_seed_same_result_at_any_speed(as_user):
    c = as_user("sergey")
    d = _patch(
        c, _draft(c, days=3), effects={"cycle_multiplier_end": 1.3, "raw_material_delays": True, "signal_gaps": True}
    )
    a = _publish_and_run(c, d, seed=7, speed=1)
    b_ = c.post(
        f"{ORG}/scenarios/{c.get(f'{ORG}/scenarios').json()['data'][0]['id']}/runs", json={"speed": 5000, "seed": 7}
    ).json()
    _advance(a["id"], step=timedelta(minutes=13))
    _advance(b_["id"])
    s = dbmod.session_factory()()
    res = []
    for rid in (a["id"], b_["id"]):
        run = s.get(SimulationRun, rid)
        assert run.status == "completed"
        res.append(
            sorted(
                (r.schema, r.record_key, r.payload_hash)
                for r in s.scalars(select(RawRecord).where(RawRecord.source_id == run.source_id))
            )
        )
    s.close()
    assert res[0] == res[1]


def test_next_shift_pauses_at_shift_end_and_completion(as_user):
    c = as_user("sergey")
    run = _publish_and_run(c, _draft(c, days=2))
    url = f"{ORG}/runs/{run['id']}/commands"
    r1 = c.post(url, json={"action": "next_shift"}).json()
    assert (
        r1["status"] == "paused" and r1["virtual_now"].endswith("16:00:00+05:00") and r1["scenario"]["days_done"] == 1
    )
    r2 = c.post(url, json={"action": "next_shift"}).json()
    assert r2["status"] == "completed" and r2["scenario"]["days_done"] == 2
    assert c.post(url, json={"action": "next_shift"}).status_code == 409  # после конца сценария смен не добавляется


def test_forecast_issued_at_cutoff_and_evaluated_later(as_user, fake_model):
    c = as_user("sergey")
    d = _patch(c, _draft(c, days=6), effects={"cycle_multiplier_end": 1.25})
    run = _publish_and_run(c, d, seed=11)
    url = f"{ORG}/runs/{run['id']}/commands"
    c.post(url, json={"action": "next_shift"})
    c.post(url, json={"action": "next_shift"})
    v = c.get(f"{ORG}/runs/{run['id']}/forecast-view").json()
    assert v["forecasts"] == [] and v["history_needed"] == 1  # две смены — прогноз ещё не выпускается
    c.post(url, json={"action": "next_shift"})
    v = c.get(f"{ORG}/runs/{run['id']}/forecast-view").json()
    f = v["current"]
    assert f["target_shift"] == "D04" and f["n_observations"] == 3 and f["cutoff"] == v["as_of"]
    assert f["range_low"] <= f["predicted_good"] <= f["range_high"] and f["evaluation"] is None
    assert f["shortfall_warning"] == (f["predicted_good"] < f["target_good"])
    assert v["summary"]["in_range_share"] is None
    assert f["target_shift_id"] is None  # результат целевой смены ещё не наступил
    issued = dict(f)
    c.post(url, json={"action": "next_shift"})
    after = c.get(f"{ORG}/forecasts/{f['id']}").json()["forecast"]
    for k in ("predicted_good", "range_low", "range_high", "issued_at", "cutoff", "n_observations"):
        assert after[k] == issued[k], k  # выпущенный прогноз неизменен
    ev = after["evaluation"]
    assert (
        ev["status"] == "evaluated"
        and ev["abs_error"] == abs(ev["actual_good"] - f["predicted_good"])
        and after["target_shift_id"]
    )

    explain_url = f"{ORG}/forecasts/{f['id']}/explanation"
    disabled = c.post(explain_url)
    assert disabled.status_code == 503 and disabled.json()["error"]["code"] == "not_configured"
    model = fake_model({"explanation": "Оценка основана на тренде полных смен.", "source_shifts": f["basis"]["inputs"]})
    assert c.post(explain_url.replace("raduga-demo", "other-org")).status_code == 404
    model.generate.assert_not_called()
    result = c.post(explain_url)
    assert result.status_code == 200 and result.json()["source_shifts"] == f["basis"]["inputs"]
    snapshot = model.generate.call_args.kwargs["payload"]
    assert set(snapshot) == {
        "predicted_good",
        "target_good",
        "range_low",
        "range_high",
        "n_observations",
        "inputs",
        "slope_per_shift",
        "residual_sd",
    }
    assert snapshot["inputs"] == f["basis"]["inputs"] and snapshot["predicted_good"] == f["predicted_good"]
    fake_model({"explanation": "Это будущее наблюдение.", "source_shifts": [f["target_shift"]]})
    rejected = c.post(explain_url)
    assert rejected.status_code == 502 and rejected.json()["error"]["code"] == "invalid_output"


def _seed_with_gap_on_day(day_index: int) -> int:
    spec = {
        "name": "x",
        "machine_id": "TPA-01",
        "duration_days": 6,
        "timezone": "Asia/Almaty",
        "schedule": {
            "shifts_per_day": 1,
            "start_local": "08:00",
            "duration_minutes": 480,
            "break_offset_minutes": 230,
            "break_minutes": 30,
        },
        "baseline": {"ideal_cycle_s": 30.0, "active_cavities": 2, "target_good": 1500},
        "effects": {
            "cycle_multiplier_end": 1.0,
            "reject_rate": 0.05,
            "raw_material_delays": False,
            "signal_gaps": True,
        },
    }
    plans = generator.schedule(spec, "2026-11-01")
    for seed in range(1, 500):
        scopes = [
            generator.day_rows(spec, seed, p, "TPA-01", "Корпус")["quality"][0]["scope"] for p in plans[: day_index + 1]
        ]
        if scopes[-1] == "observed_cycles_only" and all(s == "whole_shift" for s in scopes[:-1]):
            return seed
    raise AssertionError("seed not found")


def test_incomplete_target_defers_evaluation(as_user):
    c = as_user("sergey")
    seed = _seed_with_gap_on_day(3)  # D04 с пропуском связи
    d = _patch(c, _draft(c, days=6), effects={"signal_gaps": True})
    run = _publish_and_run(c, d, seed=seed)
    url = f"{ORG}/runs/{run['id']}/commands"
    for _ in range(4):
        c.post(url, json={"action": "next_shift"})
    v = c.get(f"{ORG}/runs/{run['id']}/forecast-view").json()
    d04 = next(f for f in v["forecasts"] if f["target_shift"] == "D04")
    assert (
        d04["evaluation"]["status"] == "deferred"
        and d04["evaluation"]["abs_error"] is None
        and d04["evaluation"]["actual_good"] is None
    )
    assert v["summary"]["evaluated"] == 0 and v["summary"]["deferred"] == 1


def test_no_future_through_any_view(as_user):
    c = as_user("sergey")
    run = _publish_and_run(c, _draft(c, days=3), seed=5)
    s = dbmod.session_factory()()
    r = s.get(SimulationRun, run["id"])
    mid = r.virtual_start + timedelta(days=1, hours=3)  # D02 11:00
    s.close()
    _advance(run["id"], mid)
    info = c.get(f"{ORG}/runs/{run['id']}").json()
    src = info["source"]["slug"]
    shifts = c.get(f"{ORG}/shifts", params={"source": src}).json()["data"]
    assert [x["external_id"] for x in shifts] == ["D01", "D02"]  # D03 ещё не началась
    d02 = next(x for x in shifts if x["external_id"] == "D02")
    a = c.get(f"{ORG}/shifts/{d02['id']}/analysis").json()
    assert a["status"] == "open" and a["metrics"]["quality"] is None
    assert max(cy["end"] for cy in a["cycles"]) <= info["virtual_now"]
    assert all(st["end"] <= info["virtual_now"] for st in a["states"])
    v = c.get(f"{ORG}/runs/{run['id']}/forecast-view").json()
    assert [o["shift"] for o in v["observations"]] == ["D01"]
    until = c.get(f"{ORG}/shifts", params={"source": src, "until": info["virtual_now"]}).json()["data"]
    assert [x["external_id"] for x in until] == ["D01"]


def test_without_slowdown_comparison(as_user):
    c = as_user("anna")
    s01 = next(
        x for x in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if x["external_id"] == "S01"
    )
    r = c.post(f"{ORG}/scenario-comparisons", json={"shift_id": s01["id"]}).json()
    n = r["scenario"]
    assert (
        n["produced"] == pytest.approx(1600) and n["rejected"] == pytest.approx(80) and n["good"] == pytest.approx(1520)
    )
    assert (
        r["delta_good"] == pytest.approx(152)
        and n["oee"] == pytest.approx(0.844444, abs=1e-5)
        and n["fulfillment"] == pytest.approx(1520 / 1500)
    )
    assert n["stop_seconds"] == 3000 and r["condition"]["slow_cycle_s"] == pytest.approx(40)
    half = c.post(f"{ORG}/scenario-comparisons", json={"shift_id": s01["id"], "target_cycle_s": 35}).json()
    assert 1368 < half["scenario"]["good"] < 1520
    assert c.post(f"{ORG}/scenario-comparisons", json={"shift_id": s01["id"], "target_cycle_s": 50}).status_code == 422


def test_scenario_permissions(as_user):
    op = as_user("dmitry")
    r = op.post(
        f"{ORG}/scenario-drafts", json={"name": "x", "machine_id": "TPA-01", "duration_days": 3, "description": ""}
    )
    assert r.status_code == 403
    viewer = as_user("viewer")
    lst = viewer.get(f"{ORG}/scenarios").json()["data"]
    assert lst, "наблюдатель видит сценарии области"
    assert viewer.post(f"{ORG}/scenarios/{lst[0]['id']}/runs", json={"speed": 5000}).status_code == 403
    # чужой прогон: отчёт виден, управление — нет
    runs = viewer.get(f"{ORG}/runs").json()["data"]
    scen = next(x for x in runs if x["kind"] == "scenario")
    assert scen["can_control"] is False
    assert viewer.post(f"{ORG}/runs/{scen['id']}/commands", json={"action": "pause"}).status_code == 403


@pytest.mark.parametrize("endpoint", ["", "/forecast-view"])
def test_view_keeps_cutoff_if_worker_commits_while_api_reads(as_user, monkeypatch, endpoint):
    from app.simulation import runs

    c = as_user("sergey")
    draft = _patch(c, _draft(c, days=5), baseline={"ideal_cycle_s": 180, "target_good": 100})
    run = _publish_and_run(c, draft)
    run_id = run["id"]
    with dbmod.session_factory()() as db:
        start = db.get(SimulationRun, run_id).virtual_start
    _advance(run_id, start + timedelta(days=2, hours=8))
    url = f"{ORG}/runs/{run_id}{endpoint}"
    before = c.get(url).json()
    original = runs.get_run

    def read_then_advance(db, ctx, run_id):
        snapshot = original(db, ctx, run_id)
        _advance(run_id, start + timedelta(days=3, hours=8))
        return snapshot

    monkeypatch.setattr(runs, "get_run", read_then_advance)
    assert c.get(url).json() == before


@pytest.mark.parametrize(
    "changes",
    [
        {"schedule": {"duration_minutes": "480"}},
        {"schedule": {"break_minutes": 30.5}},
        {"baseline": {"active_cavities": True}},
        {"effects": {"cycle_multiplier_end": "1.2"}},
        {"effects": {"stop_profile": ["поломка"]}},
    ],
)
def test_draft_keeps_invalid_json_types_and_blocks_publication(as_user, changes):
    c = as_user("sergey")
    draft = _patch(c, _draft(c), **changes)
    assert draft["validation"]["errors"]
    assert c.post(f"{ORG}/scenario-drafts/{draft['id']}/publish").status_code == 422


def test_parallel_replay_creation_assigns_distinct_sources(as_user):
    clients = [as_user("sergey"), as_user("sergey")]
    shifts = clients[0].get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    tpl = next(s["id"] for s in shifts if s["external_id"] == "S01")
    start = Barrier(2)

    def create(c):
        start.wait(timeout=10)
        response = c.post(f"{ORG}/runs", json={"template_shift_id": tpl})
        response.raise_for_status()
        return response.json()["source"]["slug"]

    with ThreadPoolExecutor(2) as workers:
        assert len(set(workers.map(create, clients))) == 2


def test_rebuilding_scenario_after_new_shift_preserves_product(as_user):
    c = as_user("sergey")
    created = _publish_and_run(c, _draft(c, days=2))
    with dbmod.session_factory()() as db:
        run = db.get(SimulationRun, created["id"])
        first = db.scalar(select(Shift).where(Shift.source_id == run.source_id))
        original = emulator.events_for(db, run)
        imported = db.scalar(select(Shift).where(Shift.machine_id == first.machine_id, Shift.external_id == "S01"))
        start = first.start + timedelta(days=365)
        db.add(
            Shift(
                organization_id=run.organization_id,
                source_id=imported.source_id,
                machine_id=first.machine_id,
                external_id="NEW-PRODUCT",
                product="Другое изделие",
                start=start,
                end=start + timedelta(hours=8),
                planned_seconds=28800,
                ideal_cycle_s=30,
                active_cavities=2,
                target_good=1000,
            )
        )
        db.flush()
        emulator.forget_events(set())
        assert emulator.events_for(db, run) == original


@pytest.mark.parametrize(("cycle", "reason"), [(0.01, "точности"), (0.5, "лимит")])
def test_scenario_blocks_unrepresentable_and_oversized_plans(as_user, cycle, reason):
    c = as_user("sergey")
    draft = _patch(c, _draft(c, days=10), baseline={"ideal_cycle_s": cycle})
    assert any(reason in e["message"] for e in draft["validation"]["errors"])
    assert c.post(f"{ORG}/scenario-drafts/{draft['id']}/publish").status_code == 422


def test_old_scenario_version_checks_size_before_generating(as_user):
    c = as_user("sergey")
    draft = _draft(c, days=10)
    version = c.post(f"{ORG}/scenario-drafts/{draft['id']}/publish").json()["version_id"]
    with dbmod.session_factory()() as db:
        old = db.get(ScenarioVersion, version)
        old.spec = {**old.spec, "baseline": {**old.spec["baseline"], "ideal_cycle_s": 0.01}}
        db.commit()
    response = c.post(f"{ORG}/scenarios/{version}/runs", json={})
    assert response.status_code == 422 and response.json()["error"]["code"] == "scenario_invalid"


def test_old_run_reproduces_the_published_gen_v1_events():
    # Контрольная сумма всех строк дня из версии 1 до изменения алгоритма размещения интервалов.
    spec = json.loads((CONTRACTS_DIR / "scenario.example.json").read_text())
    plan = generator.schedule(spec, "2026-11-01")[0]
    rows = generator.day_rows(spec, 42, plan, "TPA-01", "Корпус", version=emulator.generator_version("replay-v1"))
    digest = hashlib.sha256(json.dumps(rows, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    assert digest == "dddf8d7ea30f57a8fdaf7194cf277f372674d7f8578423a28c3bbf286954de88"


def test_draft_requires_current_machine_scope_and_write_grant(as_user, monkeypatch):
    from app.accounts.auth import OrgContext

    c = as_user("sergey")
    draft = _draft(c)
    url = f"{ORG}/scenario-drafts/{draft['id']}"
    grants = {"scenarios.read"}
    actual = OrgContext.can

    def scoped(ctx, permission, machine_external_id=None):
        if machine_external_id == draft["spec"]["machine_id"] and permission.startswith("scenarios."):
            return permission in grants
        return actual(ctx, permission, machine_external_id)

    monkeypatch.setattr(OrgContext, "can", scoped)
    changes = {"expected_revision": draft["revision"], "description": "Новое описание"}
    assert c.get(url).status_code == 200
    assert c.patch(url, json=changes).status_code == 403
    assert c.post(url + "/publish").status_code == 403
    grants.clear()
    assert c.get(url).status_code == 404
    assert c.patch(url, json=changes).status_code == 404


def test_viewer_cannot_submit_scenario_comparison(as_user):
    c = as_user("viewer")
    shifts = c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    shift = next(s for s in shifts if s["external_id"] == "S01")
    assert c.post(f"{ORG}/scenario-comparisons", json={"shift_id": shift["id"]}).status_code == 403


def test_forecast_list_query_count_is_independent_of_forecasts_in_run(as_user):
    """Удлинение истории одного прогона не должно добавлять запрос к БД за каждым прогнозом."""
    from sqlalchemy import event

    client = as_user("sergey")
    draft = _patch(client, _draft(client, days=6), baseline={"ideal_cycle_s": 180, "target_good": 100})
    run = _publish_and_run(client, draft, speed=1)
    with dbmod.session_factory()() as db:
        start = db.get(SimulationRun, run["id"]).virtual_start

    def read_list():
        statements = []

        def count_read(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT"):
                statements.append(statement)

        engine = dbmod.engine()
        event.listen(engine, "before_cursor_execute", count_read)
        try:
            response = client.get(f"{ORG}/forecasts")
            response.raise_for_status()
        finally:
            event.remove(engine, "before_cursor_execute", count_read)
        items = next(item["forecasts"] for item in response.json()["data"] if item["run"]["id"] == run["id"])
        return items, len(statements)

    _advance(run["id"], start + timedelta(days=2, hours=8))
    first, initial_count = read_list()
    _advance(run["id"], start + timedelta(days=4, hours=8))
    later, later_count = read_list()
    assert len(first) == 1 and len(later) == 3
    assert later[0]["evaluation"] and later[0]["target_shift_id"] and later[-1]["evaluation"] is None
    assert later_count == initial_count


@pytest.mark.parametrize("single_step", [False, True])
def test_late_quality_revises_forecast_evaluation(as_user, monkeypatch, single_step):
    from dataclasses import replace

    client = as_user("sergey")
    run = _publish_and_run(client, _draft(client, days=5), seed=11)
    with dbmod.session_factory()() as db:
        schedule = emulator.events_for(db, db.get(SimulationRun, run["id"]))
    quality = next(e for e in schedule if e.type == "quality" and e.row["shift_id"] == "D04")
    closed = quality.available_at
    delivered = closed + timedelta(minutes=5)
    events = sorted(
        (replace(e, available_at=delivered) if e is quality else e for e in schedule), key=lambda e: e.available_at
    )
    monkeypatch.setattr(emulator, "events_for", lambda db, run: events)
    url = f"{ORG}/runs/{run['id']}/forecast-view"
    if single_step:
        _advance(run["id"], delivered)
        issued = next(f for f in client.get(url).json()["forecasts"] if f["target_shift"] == "D04")
        assert [e["status"] for e in issued["evaluation_history"]] == ["deferred", "evaluated"]
        assert [e["revision"] for e in issued["evaluation_history"]] == [1, 2]
        # База после обновления: осталась прежняя отсрочка, сводка уже была доставлена.
        with dbmod.session_factory().begin() as db:
            first, second = db.scalars(
                select(ForecastEvaluation)
                .where(ForecastEvaluation.forecast_id == issued["id"])
                .order_by(ForecastEvaluation.revision)
            ).all()
            first.actual_revision = first.actual_shift_id = None
            db.delete(second)
        assert reconcile_legacy() == 1
        assert reconcile_legacy() == 0
        repaired = next(f for f in client.get(url).json()["forecasts"] if f["id"] == issued["id"])
        assert repaired["evaluation_history"][0]["actual_revision"] is None
        assert repaired["evaluation"] == issued["evaluation"]
        return
    _advance(run["id"], closed)
    initial = next(f for f in client.get(url).json()["forecasts"] if f["target_shift"] == "D04")
    deferred = initial["evaluation"]
    assert deferred["status"] == "deferred" and "quality_missing" in deferred["reason"]
    assert deferred["abs_error"] is None
    _advance(run["id"], delivered)
    view = client.get(url).json()
    actual = next(f for f in view["forecasts"] if f["id"] == initial["id"])
    assert actual["evaluation"]["status"] == "evaluated"
    assert actual["evaluation"]["actual_good"] == int(quality.row["produced"]) - int(quality.row["rejected"])
    assert actual["evaluation"]["abs_error"] == abs(actual["predicted_good"] - actual["evaluation"]["actual_good"])
    assert actual["evaluation_history"] == [deferred, actual["evaluation"]]
    assert view["summary"]["evaluated"] == 1 and view["summary"]["deferred"] == 0
    assert deferred["shortfall_outcome"] is None
    assert view["summary"]["in_range_share"] == int(actual["evaluation"]["in_range"])
    assert view["summary"]["shortfall_checks"][actual["evaluation"]["shortfall_outcome"]] == 1
    assert sum(view["summary"]["shortfall_checks"].values()) == 1
    for key in ("cutoff", "issued_at", "basis", "predicted_good", "range_low", "range_high"):
        assert actual[key] == initial[key]
    _advance(run["id"])
    detail = client.get(f"{ORG}/forecasts/{actual['id']}").json()["forecast"]
    assert detail["evaluation_history"] == actual["evaluation_history"]
