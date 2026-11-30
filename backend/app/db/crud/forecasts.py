"""Выпущенные прогнозы и их проверки в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Row, SQLColumnExpression, exists, func, or_, select
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql.selectable import ScalarSelect

from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.shifts import Shift


def by_target(db: Session, run_id: str, target_shift: str) -> Forecast | None:
    """Ищет уже выпущенный прогноз на заданную смену прогона."""
    return db.scalar(select(Forecast).where(Forecast.run_id == run_id, Forecast.target_shift == target_shift))


def get_forecast(db: Session, identifier: str) -> Forecast | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(Forecast, identifier)


def legacy_run_ids(db: Session) -> Sequence[str]:
    """Прогоны с отложенными проверками старого формата, требующими уточнения факта."""
    newer = aliased(ForecastEvaluation)
    return db.scalars(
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


def target_shift_id_at(source_id: str, at: datetime | SQLColumnExpression[datetime]) -> ScalarSelect[str]:
    """SQL-подзапрос для текущей строки Forecast: какая фактическая смена была доступна на момент проверки.

    Внешнее имя может повториться на другом станке. Исполнитель и карточка используют одинаковое
    окно и одинаковый порядок выбора, чтобы ссылка вела именно к проверенному факту.
    """
    return (
        select(Shift.id)
        .where(
            Shift.source_id == source_id,
            Shift.external_id == Forecast.target_shift,
            Shift.start < Forecast.target_end,
            Shift.end > Forecast.target_start,
            Shift.end <= at,
        )
        .order_by(Shift.start, Shift.id)
        .limit(1)
        .correlate_except(Shift)
        .scalar_subquery()
    )


def due_evaluations(db: Session, run_id: str, source_id: str, at: datetime) -> Sequence[Row]:
    """Прогнозы с доступным на отсечке фактом и его новой ревизией."""
    previous = aliased(ForecastEvaluation)
    latest = (
        select(ForecastEvaluation.id)
        .where(ForecastEvaluation.forecast_id == Forecast.id)
        .order_by(ForecastEvaluation.revision.desc())
        .limit(1)
        .correlate(Forecast)
        .scalar_subquery()
    )
    target = target_shift_id_at(source_id, func.coalesce(previous.evaluated_at, at))
    return db.execute(
        select(Forecast, Shift, previous)
        .select_from(Forecast)
        .outerjoin(previous, previous.id == latest)
        .join(Shift, Shift.id == func.coalesce(previous.actual_shift_id, target))
        .where(
            Forecast.run_id == run_id,
            Forecast.target_end <= at,
            Shift.source_id == source_id,
            Shift.end <= at,
            or_(previous.id.is_(None), previous.actual_revision.is_distinct_from(Shift.telemetry_revision)),
        )
    ).all()


def issued_with_history(db: Session, run_id: str, source_id: str) -> Sequence[Row]:
    """Прогнозы прогона с проверками в порядке номера ревизии."""
    target_shift_id = func.coalesce(
        ForecastEvaluation.actual_shift_id,
        target_shift_id_at(source_id, ForecastEvaluation.evaluated_at),
    )
    return db.execute(
        select(Forecast, ForecastEvaluation, target_shift_id)
        .select_from(Forecast)
        .outerjoin(ForecastEvaluation, ForecastEvaluation.forecast_id == Forecast.id)
        .where(Forecast.run_id == run_id)
        .order_by(Forecast.target_start, ForecastEvaluation.revision)
    ).all()


def create_forecast_evaluation(
    db: Session,
    *,
    forecast_id: str,
    revision: int,
    actual_shift_id: str | None,
    actual_revision: int | None,
    evaluated_at: datetime,
    status: str,
    reason: str | None,
    actual_good: int | None,
    abs_error: int | None,
    in_range: bool | None,
) -> ForecastEvaluation:
    """Сохраняет новую проверку прогноза по версии факта."""
    row = ForecastEvaluation(
        forecast_id=forecast_id,
        revision=revision,
        actual_shift_id=actual_shift_id,
        actual_revision=actual_revision,
        evaluated_at=evaluated_at,
        status=status,
        reason=reason,
        actual_good=actual_good,
        abs_error=abs_error,
        in_range=in_range,
    )
    db.add(row)
    return row


def create_forecast(
    db: Session,
    organization_id: str,
    run_id: str,
    cutoff: datetime,
    *,
    target_shift: str,
    target_start: datetime,
    target_end: datetime,
    target_good: int,
    model_version: str,
    prediction: dict,
) -> Forecast:
    """Фиксирует расчёт модели и границу наблюдений для последующей проверки прогноза."""
    forecast = Forecast(
        organization_id=organization_id,
        run_id=run_id,
        issued_at=cutoff,
        cutoff=cutoff,
        target_shift=target_shift,
        target_start=target_start,
        target_end=target_end,
        target_good=target_good,
        model_version=model_version,
        **prediction,
    )
    db.add(forecast)
    return forecast
