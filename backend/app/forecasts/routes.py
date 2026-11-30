"""Маршруты прогнозов по прогонам сценариев (ADR-0011): экран прогноза прогона, список и карточка прогноза."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.crud import simulation as simulation_crud
from app.db.session import get_db
from app.forecasts import explanation
from app.forecasts import queries as forecast_queries
from app.forecasts.schemas import ForecastDetailOut, ForecastListOut, ForecastViewOut
from app.llm.port import ModelError
from app.simulation import runs as run_queries

router = APIRouter(prefix=API_PREFIX)


@router.get("/organizations/{org_slug}/runs/{run_id}/forecast-view", response_model=ForecastViewOut)
def run_forecast_view(run_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Прогноз прогона по сценарию до его виртуальных часов. Право scenarios.read на станок."""
    run = run_queries.get_run(db, ctx, run_id)
    if run.kind != "scenario":
        raise HTTPException(409, {"code": "not_scenario", "message": "Прогноз строится для прогонов по сценарию."})
    return forecast_queries.forecast_view(db, run)


@router.get("/organizations/{org_slug}/forecasts", response_model=ForecastListOut)
def forecasts_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Все прогнозы по прогонам сценариев. Право scenarios.read; прогоны вне области скрыты."""
    if not ctx.can_any("scenarios.read"):
        raise forbidden("Нет доступа к прогнозам.")
    return {"data": forecast_queries.list_forecasts(db, ctx)}


@router.get("/organizations/{org_slug}/forecasts/{forecast_id}", response_model=ForecastDetailOut)
def forecast_get(forecast_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Прогноз с его прогоном и экраном прогноза. Право scenarios.read на станок прогона."""
    forecast = forecast_queries.get_forecast(db, ctx, forecast_id)
    run = simulation_crud.get_simulation_run(db, forecast.run_id)
    view = forecast_queries.forecast_view(db, run)
    return {
        "forecast": next(item for item in view["forecasts"] if item["id"] == forecast.id),
        "run": run_queries.run_dict(db, ctx, run, with_feed=False),
        "view": view,
    }


@router.post("/organizations/{org_slug}/forecasts/{forecast_id}/explanation")
def explain_forecast(forecast_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Пояснить уже выпущенный прогноз. Для вызова модели требуется ai.ask на станок прогона."""
    forecast = forecast_queries.get_forecast(db, ctx, forecast_id)
    run = simulation_crud.get_simulation_run(db, forecast.run_id)
    ctx.require("ai.ask", run_queries.run_machine(db, run))
    snapshot = explanation.forecast_snapshot(forecast)
    db.close()  # освобождаем соединение с PostgreSQL до сетевого запроса к модели
    try:
        return explanation.explain(snapshot)
    except ModelError as exc:
        status = 503 if exc.code in {"not_configured", "rate_limited", "connection_error"} else 502
        raise HTTPException(status, {"code": exc.code, "message": exc.message}) from exc
