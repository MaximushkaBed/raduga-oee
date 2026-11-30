"""Матрица корреляций показателей по сменам: статистика без БД и ответ API на учебном наборе."""

from math import isclose

import pytest

from app.shifts import correlation

ORG = "/api/v1/organizations/raduga-demo"
URL = f"{ORG}/analytics/correlations"


def _row(**values):
    """Строка показателей смены: неуказанные — None."""
    return {m.key: values.get(m.key) for m in correlation.METRICS}


def _cell(report, a, b):
    keys = [m["key"] if isinstance(m, dict) else m.key for m in report["metrics"]]
    return report["cells"][keys.index(a)][keys.index(b)]


def test_pearson_matches_hand_calculation():
    # точная линейная связь и обратная; третий ряд посчитан вручную: r = 0.8
    assert correlation.pearson([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]) == (1.0, None)
    assert correlation.pearson([1, 2, 3, 4, 5], [5, 4, 3, 2, 1]) == (-1.0, None)
    r, reason = correlation.pearson([1, 2, 3, 4, 5], [1, 3, 2, 5, 4])
    assert reason is None and isclose(r, 0.8)


def test_unknown_is_null_with_reason_not_zero():
    assert correlation.pearson([1, 2, 3, 4], [1, 2, 3, 4]) == (None, "too_few_shifts")
    assert correlation.pearson([1, 2, 3, 4, 5], [7, 7, 7, 7, 7]) == (None, "constant")


def test_matrix_drops_missing_values_pairwise_and_marks_formula_pairs():
    rows = [
        _row(oee=x / 10, availability=x / 10, stop_minutes=50 - x, performance=None if x == 1 else 0.9)
        for x in range(1, 7)
    ]
    cells = correlation.matrix(rows)
    report = {"metrics": correlation.METRICS, "cells": cells}
    oee_av = _cell(report, "oee", "availability")
    assert (oee_av["r"], oee_av["n"], oee_av["definitional"]) == (1.0, 6, True)
    # смена без производительности выпадает только из пар с ней
    assert _cell(report, "oee", "performance")["n"] == 5
    assert _cell(report, "oee", "performance")["reason"] == "constant"
    assert _cell(report, "availability", "stop_minutes")["r"] == -1.0
    # показатель, которого нет ни в одной смене
    assert _cell(report, "quality", "oee") == {"r": None, "n": 0, "reason": "too_few_shifts", "definitional": True}
    assert not _cell(report, "stop_minutes", "slowdown_minutes")["definitional"]


def test_manager_sees_complete_shifts_and_why_others_are_excluded(as_user):
    c = as_user("anna")
    r = c.get(URL, params={"source": "training-01"})
    assert r.status_code == 200
    report = r.json()
    assert report["method"] == "pearson" and report["machines"] == ["TPA-01", "TPA-02"]
    # S10 со 100 минутами без связи не входит: её OEE неизвестен
    assert report["shifts_used"] + report["shifts_excluded"] == 10
    assert report["shifts_excluded"] >= 1 and report["excluded_reasons"]["no_signal"] >= 1
    keys = [m["key"] for m in report["metrics"]]
    assert len(report["cells"]) == len(keys) and all(len(row) == len(keys) for row in report["cells"])
    for i, row in enumerate(report["cells"]):
        for j, cell in enumerate(row):
            # матрица симметрична, коэффициент в пределах [-1, 1]
            assert cell == report["cells"][j][i]
            assert cell["r"] is None or -1 <= cell["r"] <= 1
    assert _cell(report, "oee", "availability")["n"] == report["shifts_used"]


def test_machine_filter_and_scope(as_user):
    anna = as_user("anna")
    one = anna.get(URL, params={"source": "training-01", "machine": "TPA-02"}).json()
    assert one["machine"] == "TPA-02" and one["shifts_used"] + one["shifts_excluded"] == 5
    # оператор TPA-01 не видит TPA-02: ни в списке станков, ни в данных
    dmitry = as_user("dmitry")
    own = dmitry.get(URL, params={"source": "training-01"}).json()
    assert own["machines"] == ["TPA-01"]
    hidden = dmitry.get(URL, params={"source": "training-01", "machine": "TPA-02"}).json()
    assert (hidden["shifts_used"], hidden["shifts_excluded"]) == (0, 0)
    assert _cell(hidden, "oee", "quality")["reason"] == "too_few_shifts"


@pytest.mark.parametrize(
    ("user", "params", "status"),
    [
        ("alexey", {"source": "training-01"}, 403),  # администратор без производственной роли
        ("anna", {"source": "no-such-source"}, 404),
        ("anna", {}, 422),
    ],
)
def test_access_and_validation(as_user, user, params, status):
    r = as_user(user).get(URL, params=params)
    assert r.status_code == status
    assert r.json()["request_id"] == r.headers["X-Request-ID"]


def test_shift_drilldown_matches_matrix_and_access(as_user):
    """У каждой пары столько же исходных смен, сколько в n, а исключения объяснены на уровне смены."""
    params = {"source": "training-01", "include_shifts": "true"}
    manager = as_user("anna")
    report = manager.get(URL, params=params).json()
    rows = report["shifts"]
    assert len(rows) == len({row["shift_id"] for row in rows}) == 10
    excluded = next(row for row in rows if row["shift"] == "S10")
    assert excluded["values"] is None and "no_signal" in excluded["excluded_reasons"]
    s01 = next(row for row in rows if row["shift"] == "S01")
    metrics = manager.get(f"{ORG}/shifts/{s01['shift_id']}/analysis").json()["metrics"]
    assert s01["values"]["oee"] == metrics["oee"]
    for i, a in enumerate(report["metrics"]):
        for j, b in enumerate(report["metrics"]):
            assert report["cells"][i][j]["n"] == sum(
                row["values"] is not None and all(row["values"][key] is not None for key in (a["key"], b["key"]))
                for row in rows
            )
    hidden = as_user("dmitry").get(URL, params={**params, "machine": "TPA-02"}).json()
    assert hidden["shifts"] == []
    assert manager.get(URL, params={"source": "training-01"}).json()["shifts"] is None
    assert correlation.pearson([0.1] * 7, list(range(7))) == (None, "constant")
