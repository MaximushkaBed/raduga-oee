"""Прогноз работы станка по фактическим сменам: модель baseline, допущение о следующей смене, права."""

import pytest

from app.forecasts.baseline import MODEL_VERSION

ORG = "/api/v1/organizations/raduga-demo"


def test_outlook_on_training_set(as_user):
    r = as_user("anna").get(f"{ORG}/outlook", params={"source": "training-01"})
    assert r.status_code == 200
    body = r.json()
    assert [m["machine"] for m in body["machines"]] == ["TPA-01", "TPA-02"]
    tpa1, tpa2 = body["machines"]
    # у TPA-01 пять полных смен: прогноз по ним, план следующей — как последняя, через сутки
    f = tpa1["forecast"]
    assert f["shortfall_warning"] == (f["predicted_good"] < tpa1["next"]["target_good"])
    assert f["plan_delta_good"] == -49
    assert tpa2["forecast"]["plan_delta_good"] == 98
    assert f["model"] == MODEL_VERSION and f["n_observations"] == 5
    assert f["range_low"] <= f["predicted_good"] <= f["range_high"]
    assert tpa1["next"] == {**tpa1["next"], "assumed": True, "target_good": 1500, "date": "2026-11-06"}
    assert abs(f["fulfillment"] - f["predicted_good"] / 1500) < 1e-9
    # у TPA-02 S10 неполная: в историю входит, в подбор тренда — нет
    assert "S10" in tpa2["forecast"]["excluded_incomplete"] and tpa2["forecast"]["n_observations"] == 4
    s10 = next(h for h in tpa2["history"] if h["shift"] == "S10")
    assert s10["complete"] is False


def test_machine_filter_and_access(as_user):
    one = as_user("anna").get(f"{ORG}/outlook", params={"source": "training-01", "machine": "TPA-02"}).json()
    assert [m["machine"] for m in one["machines"]] == ["TPA-02"]
    own = as_user("dmitry").get(f"{ORG}/outlook", params={"source": "training-01"}).json()
    assert [m["machine"] for m in own["machines"]] == ["TPA-01"]


def test_outlook_query_count_is_independent_of_machine_and_shift_count(as_user, capture_sql):
    client = as_user("anna")
    params = {"source": "training-01"}
    with capture_sql() as single_sql:
        one = client.get(f"{ORG}/outlook", params={**params, "machine": "TPA-02"})
    with capture_sql() as all_sql:
        both = client.get(f"{ORG}/outlook", params=params)
    one.raise_for_status()
    both.raise_for_status()
    selected = one.json()["machines"]
    machines = both.json()["machines"]
    assert selected == [machines[1]]
    assert len(selected[0]["history"]) == 5
    assert sum(len(row["history"]) for row in machines) == 10
    assert len(single_sql) == len(all_sql)
    assert not any("from cycles" in sql for sql in all_sql)


@pytest.mark.parametrize(
    ("user", "params", "status"),
    [
        ("dmitry", {"source": "training-01", "machine": "TPA-02"}, 404),
        ("anna", {"source": "no-such-source"}, 404),
        ("anna", {}, 422),
    ],
)
def test_outlook_errors(as_user, user, params, status):
    r = as_user(user).get(f"{ORG}/outlook", params=params)
    assert r.status_code == status


def test_outlook_resets_samples_on_change_of_product():
    from datetime import UTC, datetime, timedelta
    from types import SimpleNamespace

    from app.reporting.machine_outlook import _machine_outlook

    start = datetime(2026, 11, 1, tzinfo=UTC)
    shifts = [
        SimpleNamespace(
            id=str(i),
            external_id=str(i),
            start=start + timedelta(days=i),
            end=start + timedelta(days=i, hours=8),
            target_good=10,
            product=product,
            active_cavities=2,
            planned_seconds=27000,
            ideal_cycle_s=30,
        )
        for i, product in enumerate(["А", "А", "А", "Б"])
    ]
    calcs = [dict(complete=True, good=10, open=False, incomplete_reasons=[]) for _ in shifts]
    result = _machine_outlook("М", list(zip(shifts, calcs, strict=True)))
    assert result["forecast"] is None and len(result["history"]) == 4
