"""Профили остановок, независимые эффекты и воспроизведение ранее сохранённых прогонов."""

import hashlib
import json
from datetime import datetime

import pytest

from app.core.config import CONTRACTS_DIR
from app.db import session as dbmod
from app.db.models.simulation import SimulationRun
from app.simulation import emulator, generator


@pytest.fixture
def spec():
    return json.loads((CONTRACTS_DIR / "scenario.example.json").read_text())


def _rows(spec, seed=42, version=None):
    plan = generator.schedule(spec, "2026-11-01")[0]
    return generator.day_rows(spec, seed, plan, "TPA-01", "Корпус", version=version)


@pytest.mark.parametrize("explicit", [False, True])
def test_mixed_profile_keeps_gen_v2_output(spec, explicit):
    if explicit:
        spec["effects"]["stop_profile"] = "mixed"
    # Снимок примера в gen-v2 до появления профилей; проверяем все строки, включая циклы и ОТК.
    rows = _rows(spec)
    assert _rows(spec, version=emulator.generator_version("replay-v2")) == rows
    digest = hashlib.sha256(json.dumps(rows, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    assert digest == "3dfd4be2332346cf143311693525344c72e1477aa92b30f2ab5e0e52e05b7e91"


@pytest.mark.parametrize(
    ("profile", "cause", "min_count", "max_count", "min_minutes", "max_minutes"),
    [("none", None, 0, 0, 0, 0), ("changeover", "changeover", 1, 1, 30, 60), ("short_failures", "failure", 2, 4, 3, 8)],
)
def test_profile_yields_matching_intervals_evidence_and_output(
    spec, profile, cause, min_count, max_count, min_minutes, max_minutes
):
    spec["effects"].update(stop_profile=profile, raw_material_delays=False, signal_gaps=False)
    rows = _rows(spec)
    stops = [row for row in rows["states"] if row["state"] == "STOP"]
    assert min_count <= len(stops) <= max_count and len(rows["messages"]) == len(stops)
    for stop, message in zip(stops, rows["messages"], strict=True):
        start = datetime.fromisoformat(stop["start"])
        end = datetime.fromisoformat(stop["end"])
        assert min_minutes <= (end - start).total_seconds() / 60 <= max_minutes
        assert start < datetime.fromisoformat(message["time"]) < end
        assert message["message"] in {text for text, _ in generator.CAUSE_TEXTS[cause]}
    assert rows["quality"][0]["scope"] == "whole_shift"
    assert int(rows["quality"][0]["produced"]) == sum(int(cycle["produced"]) for cycle in rows["cycles"])


def test_no_background_stops_still_allows_material_wait_and_unknown_time(spec):
    spec["effects"].update(stop_profile="none", raw_material_delays=True, signal_gaps=True)
    rows = _rows(spec, seed=22)
    assert [row["message"] for row in rows["messages"]] == ["Нижний уровень в бункере"]
    assert sum(row["state"] == "STOP" for row in rows["states"]) == 1
    assert sum(row["state"] == "NO_SIGNAL" for row in rows["states"]) == 1
    assert rows["quality"][0]["scope"] == "observed_cycles_only"


def test_changeover_without_room_keeps_the_short_shift_intact(spec):
    spec["schedule"].update(duration_minutes=65, break_minutes=0)
    spec["effects"].update(stop_profile="changeover", raw_material_delays=False, signal_gaps=False)
    rows = _rows(spec)
    assert [row["state"] for row in rows["states"]] == ["RUN"]
    assert rows["states"][0]["end"] == rows["shifts"][0]["end"]
    assert rows["messages"] == []


@pytest.mark.parametrize(("profile", "engine_version"), [("mixed", "replay-v2"), ("short_failures", "replay-v3")])
def test_launch_pins_engine_for_reconstruction(as_user, profile, engine_version):
    client = as_user("sergey")
    org = "/api/v1/organizations/raduga-demo"
    draft = client.post(f"{org}/scenario-drafts", json={"name": "Профили", "machine_id": "TPA-01", "duration_days": 1})
    draft.raise_for_status()
    path = f"{org}/scenario-drafts/{draft.json()['id']}"
    client.patch(
        path, json={"expected_revision": draft.json()["revision"], "effects": {"stop_profile": profile}}
    ).raise_for_status()
    published = client.post(f"{path}/publish")
    published.raise_for_status()
    launched = client.post(f"{org}/scenarios/{published.json()['version_id']}/runs", json={"seed": 42})
    launched.raise_for_status()
    assert launched.json()["engine_version"] == engine_version
    with dbmod.session_factory()() as db:
        run = db.get(SimulationRun, launched.json()["id"])
        rebuilt = emulator.scenario_events(db, run)
        assert rebuilt == emulator.events_for(db, run)
        if profile == "short_failures":
            stops = [e for e in rebuilt if e.type == "state_change" and e.row["state"] == "STOP"]
            assert 2 <= len(stops) <= 4
