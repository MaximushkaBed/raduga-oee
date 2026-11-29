"""Прогнозы прогонов по сценарию (экраны 06, 07; ADR-0010, ADR-0011): вид прогноза, список и доступ.

Только чтение: прогнозы выпускает и проверяет app.forecasts.forecasting, прогноз неизменен после
выпуска. Доступ к прогнозу — как у его прогона; ничего позже виртуальных часов прогона не показывается
(adr/0009-virtual-clock-no-future-leakage.md).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import _local_date, iso
from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.shifts import Shift
from app.db.models.simulation import SimulationRun
from app.forecasts import baseline, forecasting
from app.simulation.runs import get_run, run_dict, run_machine


def _evaluation_dict(ev: ForecastEvaluation | None) -> dict | None:
    """Проверка прогноза по факту: evaluated (с ошибкой в штуках) или deferred (факт неполон); None — ещё рано."""
    if ev is None:
        return None
    return {
        "status": ev.status,
        "actual_good": ev.actual_good,
        "abs_error": ev.abs_error,
        "in_range": ev.in_range,
        "reason": ev.reason,
        "evaluated_at": iso(ev.evaluated_at),
    }


def forecast_dict(db: Session, f: Forecast) -> dict:
    """Выпущенный прогноз годных (штуки) с диапазоном, основаниями и результатом проверки.

    Прогноз неизменен после выпуска; проверка хранится отдельно (ADR-0011).
    """
    evaluation = db.scalar(select(ForecastEvaluation).where(ForecastEvaluation.forecast_id == f.id))
    target_shift = db.scalar(
        select(Shift)
        .join(SimulationRun, SimulationRun.source_id == Shift.source_id)
        .where(SimulationRun.id == f.run_id, Shift.external_id == f.target_shift)
    )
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
        "target_shift_id": target_shift.id if target_shift is not None and evaluation is not None else None,
        "model_version": f.model_version,
        "predicted_good": f.predicted_good,
        "range_low": f.range_low,
        "range_high": f.range_high,
        "n_observations": f.n_observations,
        "basis": f.basis,
        "evaluation": _evaluation_dict(evaluation),
    }


def forecast_view(db: Session, ctx: OrgContext, run: SimulationRun) -> dict:
    """Экран прогноза прогона: наблюдения до текущих виртуальных часов, выпущенные прогнозы и факторы.

    Ничего позже часов прогона не показывается (ADR-0009). current — последний ещё не проверенный прогноз;
    mean_abs_error — средняя абсолютная ошибка (штуки) по проверенным; history_needed — сколько полных
    смен не хватает до первого прогноза.
    """
    hist = forecasting.history(db, run.source_id, run.virtual_now)
    forecasts = db.scalars(select(Forecast).where(Forecast.run_id == run.id).order_by(Forecast.target_start)).all()
    issued = [forecast_dict(db, f) for f in forecasts]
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
                "date": _local_date(h["start"]),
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
        "factors": forecasting.factors(db, run.source_id, run.virtual_now),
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
        forecasts = db.scalars(select(Forecast).where(Forecast.run_id == run.id).order_by(Forecast.target_start)).all()
        out.append(
            {"run": run_dict(db, ctx, run, with_feed=False), "forecasts": [forecast_dict(db, f) for f in forecasts]}
        )
    return out
