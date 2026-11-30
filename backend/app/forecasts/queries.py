"""Прогнозы прогонов по сценарию (экраны 06, 07; ADR-0010, ADR-0011): вид прогноза, список и доступ.

Только чтение: прогнозы выпускает и проверяет app.forecasts.forecasting, прогноз неизменен после
выпуска. Доступ к прогнозу — как у его прогона; ничего позже виртуальных часов прогона не показывается
(adr/0009-virtual-clock-no-future-leakage.md).
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso, local_date
from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.simulation import SimulationRun
from app.forecasts import baseline, forecasting
from app.simulation.runs import get_run, run_dict, run_machine


def _evaluation_dict(ev: ForecastEvaluation) -> dict:
    """Возвращает результат одной проверки с версией принятого факта."""
    return {
        "revision": ev.revision,
        "actual_revision": ev.actual_revision,
        "status": ev.status,
        "actual_good": ev.actual_good,
        "abs_error": ev.abs_error,
        "in_range": ev.in_range,
        "reason": ev.reason,
        "evaluated_at": iso(ev.evaluated_at),
    }


def _issued_forecasts(db: Session, run: SimulationRun) -> list[dict]:
    """Один запрос на прогон со всеми оценками. До проверки ссылка на целевую смену остаётся пустой."""
    target_shift_id = func.coalesce(
        ForecastEvaluation.actual_shift_id,
        forecasting.target_shift_id_at(run.source_id, ForecastEvaluation.evaluated_at),
    )
    rows = db.execute(
        select(Forecast, ForecastEvaluation, target_shift_id)
        .select_from(Forecast)
        .outerjoin(ForecastEvaluation, ForecastEvaluation.forecast_id == Forecast.id)
        .where(Forecast.run_id == run.id)
        .order_by(Forecast.target_start, ForecastEvaluation.revision)
    )
    issued = {}
    for forecast, evaluation, shift_id in rows:
        if forecast.id not in issued:
            issued[forecast.id] = _forecast_dict(forecast)
        item = issued[forecast.id]
        if evaluation is not None:
            item["target_shift_id"] = shift_id
            item["evaluation"] = _evaluation_dict(evaluation)
            item["evaluation_history"].append(item["evaluation"])
    return list(issued.values())


def _forecast_dict(f: Forecast) -> dict:
    """Контракт карточки прогноза. Все данные уже прочитаны в одном снимке."""
    return {
        "id": f.id,
        "run_id": f.run_id,
        "issued_at": iso(f.issued_at),
        "cutoff": iso(f.cutoff),
        "target_shift": f.target_shift,
        "target_start": iso(f.target_start),
        "target_end": iso(f.target_end),
        "target_good": f.target_good,
        # ссылка на результат целевой смены — только после её проверки, чтобы не подталкивать к будущему
        "target_shift_id": None,
        "model_version": f.model_version,
        "predicted_good": f.predicted_good,
        "range_low": f.range_low,
        "range_high": f.range_high,
        "n_observations": f.n_observations,
        "basis": f.basis,
        "evaluation": None,
        "evaluation_history": [],
    }


def forecast_view(db: Session, run: SimulationRun) -> dict:
    """Экран прогноза прогона: наблюдения до текущих виртуальных часов, выпущенные прогнозы и факторы.

    Ничего позже часов прогона не показывается (ADR-0009). current — последний ещё не проверенный прогноз;
    mean_abs_error — средняя абсолютная ошибка (штуки) по проверенным; history_needed — сколько полных
    смен не хватает до первого прогноза.
    """
    hist = forecasting.history(db, run.source_id, run.virtual_now)
    issued = _issued_forecasts(db, run)
    current = next((f for f in reversed(issued) if f["evaluation"] is None), None)
    checked = [f for f in issued if f["evaluation"] and f["evaluation"]["status"] == "evaluated"]
    complete = [h for h in hist if h["complete"]]
    mean_abs_error = (sum(f["evaluation"]["abs_error"] for f in checked) / len(checked)) if checked else None
    return {
        "as_of": iso(run.virtual_now),
        "observations": [
            {
                "shift": h["shift"],
                "shift_id": h["shift_id"],
                "date": local_date(h["start"]),
                "good": h["good"],
                "complete": h["complete"],
                "target_good": h["target_good"],
                "incomplete_reasons": h["incomplete_reasons"],
            }
            for h in hist
        ],
        "forecasts": issued,
        "current": current,
        "summary": {
            "issued": len(issued),
            "evaluated": len(checked),
            "in_range": sum(1 for f in checked if f["evaluation"]["in_range"]),
            "deferred": sum(1 for f in issued if f["evaluation"] and f["evaluation"]["status"] == "deferred"),
            "pending": sum(1 for f in issued if f["evaluation"] is None),
            "mean_abs_error": mean_abs_error,
        },
        "history_needed": max(0, baseline.MIN_HISTORY - len(complete)),
        "min_history": baseline.MIN_HISTORY,
        "model_version": baseline.MODEL_VERSION,
        "factors": forecasting.factors(db, hist),
    }


def get_forecast(db: Session, ctx: OrgContext, forecast_id: str) -> Forecast:
    """Прогноз по id; доступ — как у его прогона (scenarios.read на станок), иначе одинаковый 404."""
    f = db.get(Forecast, forecast_id)
    if f is None or f.organization_id != ctx.org.id:
        raise not_found("Прогноз не найден.")
    get_run(db, ctx, f.run_id)  # та же проверка области, что у прогона
    return f


def list_forecasts(db: Session, ctx: OrgContext) -> list[dict]:
    """Прогоны по сценарию с их прогнозами, новые сверху; прогоны станков вне области пропускаются."""
    out = []
    for run in db.scalars(
        select(SimulationRun)
        .where(SimulationRun.organization_id == ctx.org.id, SimulationRun.kind == "scenario")
        .order_by(SimulationRun.created_at.desc())
    ):
        if not ctx.can("scenarios.read", run_machine(db, run)):
            continue
        out.append({"run": run_dict(db, ctx, run, with_feed=False), "forecasts": _issued_forecasts(db, run)})
    return out
