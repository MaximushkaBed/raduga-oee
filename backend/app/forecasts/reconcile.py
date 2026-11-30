"""Разовая сверка отложенных оценок прежнего релиза с уже принятыми данными."""

import logging

from sqlalchemy import exists, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import aliased

from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.session import session_factory
from app.forecasts.forecasting import evaluate_due
from app.observability import configure_logging, log_event
from app.simulation.emulator import lock_run


def reconcile_legacy() -> int:
    """Дополняет историю на опубликованных часах прогона, включая уже завершённые прогоны."""
    sessions = session_factory()
    newer = aliased(ForecastEvaluation)
    with sessions() as db:
        run_ids = db.scalars(
            select(Forecast.run_id)
            .join(ForecastEvaluation, ForecastEvaluation.forecast_id == Forecast.id)
            .where(
                ForecastEvaluation.actual_revision.is_(None),
                ForecastEvaluation.status == "deferred",
                ~exists().where(newer.forecast_id == Forecast.id, newer.revision > ForecastEvaluation.revision),
            )
            .distinct()
            .order_by(Forecast.run_id)
        ).all()
    added = 0
    for run_id in run_ids:
        with sessions.begin() as db:
            run = lock_run(db, run_id)
            if run:
                added += evaluate_due(db, run.id, run.source_id, run.virtual_now)
    return added


if __name__ == "__main__":
    configure_logging("forecast-reconcile", None)
    try:
        count = reconcile_legacy()
    except SQLAlchemyError as exc:
        log_event(logging.getLogger(__name__), logging.ERROR, "forecast.reconcile_failed", exc)
        raise SystemExit(1) from None
    print(f"Добавлено оценок по принятому факту: {count}")
