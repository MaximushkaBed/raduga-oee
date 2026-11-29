"""Прогноз отделён от симулятора: явные план, история и отсечка; произвольные идентификаторы смен (ADR-0011)."""

from datetime import UTC, datetime, timedelta

import pytest

from app.forecasts.baseline import ShiftPlan, predict
from app.simulation import generator

ORG = "/api/v1/organizations/raduga-demo"
T0 = datetime(2026, 11, 1, 3, 0, tzinfo=UTC)


def _hist(goods: list[int | None], names: list[str] | None = None) -> list[dict]:
    """История из суточных смен; None — неполная смена (номер на оси она всё равно занимает)."""
    names = names or [f"S{i}" for i in range(len(goods))]
    return [
        {
            "shift": name,
            "start": T0 + timedelta(days=i),
            "end": T0 + timedelta(days=i, hours=8),
            "complete": g is not None,
            "good": g if g is not None else 0,
        }
        for i, (g, name) in enumerate(zip(goods, names, strict=True))
    ]


def test_trend_observes_cutoff_and_does_not_depend_on_external_ids():
    history = _hist([1500, 1480, 1460, 2500], ["Утро-907", "B-112", "night", "будущее"])
    cutoff = history[2]["end"]
    plan = ShiftPlan("Смена 5", cutoff + timedelta(hours=16), cutoff + timedelta(hours=24), 1500)
    result = predict(list(reversed(history)), plan, cutoff)
    assert result["predicted_good"] == 1440
    assert result["basis"]["inputs"] == ["Утро-907", "B-112", "night"]
    assert result == predict(history[:3], plan, cutoff)


def test_forecast_rejects_plan_before_cutoff():
    hist = _hist([1500, 1490, 1480])
    cutoff = hist[-1]["end"]
    started = ShiftPlan("X", cutoff - timedelta(minutes=1), cutoff + timedelta(hours=8), 1500)
    with pytest.raises(ValueError):
        predict(hist, started, cutoff)


def _run(c, monkeypatch, rename=None):
    """Сценарный прогон на 5 смен; rename — подмена идентификаторов смен в расписании генератора."""
    if rename:
        original = generator.schedule

        def schedule(spec, start_date):
            plans = original(spec, start_date)
            for p in plans:
                p.shift_id = rename[p.index]
            return plans

        monkeypatch.setattr(generator, "schedule", schedule)
    d = c.post(
        f"{ORG}/scenario-drafts",
        json={"name": "Прогноз", "machine_id": "TPA-01", "duration_days": 5, "description": "Цикл растёт."},
    ).json()
    d = c.patch(
        f"{ORG}/scenario-drafts/{d['id']}",
        json={"expected_revision": d["revision"], "effects": {"cycle_multiplier_end": 1.2}},
    ).json()
    v = c.post(f"{ORG}/scenario-drafts/{d['id']}/publish").json()
    r = c.post(f"{ORG}/scenarios/{v['version_id']}/runs", json={"speed": 5000, "seed": 7})
    assert r.status_code == 201, r.text
    run = r.json()
    for _ in range(4):
        c.post(f"{ORG}/runs/{run['id']}/commands", json={"action": "next_shift"})
    return c.get(f"{ORG}/runs/{run['id']}/forecast-view").json()


def test_arbitrary_shift_ids_give_same_forecasts_as_d_series(as_user, monkeypatch):
    c = as_user("sergey")
    plain = _run(c, monkeypatch)
    names = ["Утро-907", "B-112", "night", "Смена 5", "Z-001"]
    odd = _run(c, monkeypatch, rename=names)
    assert [f["target_shift"] for f in plain["forecasts"]] == ["D04", "D05"]
    assert [f["target_shift"] for f in odd["forecasts"]] == ["Смена 5", "Z-001"]
    for a, b in zip(plain["forecasts"], odd["forecasts"], strict=True):
        for k in ("predicted_good", "range_low", "range_high", "n_observations", "target_good"):
            assert a[k] == b[k], k
        assert b["cutoff"] == b["issued_at"] and b["target_start"] >= b["cutoff"]
    assert odd["forecasts"][0]["basis"]["inputs"] == names[:3]
    first = odd["forecasts"][0]
    assert first["evaluation"]["status"] == "evaluated" and first["target_shift_id"]  # факт найден по своему ID
    assert odd["forecasts"][1]["evaluation"] is None  # целевая смена ещё не закрыта
