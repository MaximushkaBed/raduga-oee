"""Выпущенные прогнозы и их оценки по фактическому выпуску."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_id
from app.db.types import UTCDateTime, utcnow


class Forecast(Base):
    """Выпущенный прогноз неизменяем: момент выпуска, отсечка входов, цель, версия модели, значение, основания."""

    __tablename__ = "forecasts"
    __table_args__ = (
        UniqueConstraint("run_id", "target_shift"),
        ForeignKeyConstraint(
            ["organization_id", "run_id"],
            ["simulation_runs.organization_id", "simulation_runs.id"],
            name="fk_forecasts_simulation_runs_scope",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    run_id: Mapped[str] = mapped_column(ForeignKey("simulation_runs.id"))
    issued_at: Mapped[datetime] = mapped_column(UTCDateTime)  # виртуальное время выпуска
    cutoff: Mapped[datetime] = mapped_column(UTCDateTime)  # входы доступны строго до этой отсечки
    target_shift: Mapped[str] = mapped_column(String(32))  # external_id прогнозируемой смены
    target_start: Mapped[datetime] = mapped_column(UTCDateTime)
    target_end: Mapped[datetime] = mapped_column(UTCDateTime)
    target_good: Mapped[int] = mapped_column(Integer)  # заранее известное задание
    model_version: Mapped[str] = mapped_column(String(32))
    predicted_good: Mapped[int] = mapped_column(Integer)  # прогноз годных, штуки
    range_low: Mapped[int] = mapped_column(Integer)  # нижняя граница диапазона, штуки
    range_high: Mapped[int] = mapped_column(Integer)
    n_observations: Mapped[int] = mapped_column(Integer)  # число полных смен в основании прогноза
    basis: Mapped[dict] = mapped_column(JSON)  # метод, входные смены, наклон и разброс — откуда взялось число
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ForecastEvaluation(Base):
    """Проверка прогноза по факту целевой смены; хранится отдельно, чтобы сам прогноз не менялся."""

    __tablename__ = "forecast_evaluations"
    __table_args__ = (
        UniqueConstraint("forecast_id", "revision", name="uq_forecast_evaluation_revision"),
        UniqueConstraint("forecast_id", "actual_shift_id", "actual_revision", name="uq_forecast_evaluation_fact"),
        CheckConstraint("revision > 0", name="ck_forecast_evaluation_revision"),
        CheckConstraint(
            "(actual_shift_id IS NULL) = (actual_revision IS NULL) AND actual_revision >= 0",
            name="ck_forecast_evaluation_fact",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    forecast_id: Mapped[str] = mapped_column(ForeignKey("forecasts.id"))
    revision: Mapped[int] = mapped_column(Integer, server_default="1")
    # У оценок прежнего релиза версия фактической смены не была записана.
    actual_shift_id: Mapped[str | None] = mapped_column(ForeignKey("shifts.id", name="fk_forecast_evaluation_shift"))
    actual_revision: Mapped[int | None] = mapped_column(BigInteger)
    status: Mapped[str] = mapped_column(String(16))  # evaluated / deferred
    actual_good: Mapped[int | None] = mapped_column(Integer)  # None, если факт неполон (deferred)
    abs_error: Mapped[int | None] = mapped_column(Integer)  # |факт − прогноз|, штуки
    in_range: Mapped[bool | None] = mapped_column(Boolean)
    reason: Mapped[str | None] = mapped_column(String(64))  # почему отложено, например no_signal
    evaluated_at: Mapped[datetime] = mapped_column(UTCDateTime)
