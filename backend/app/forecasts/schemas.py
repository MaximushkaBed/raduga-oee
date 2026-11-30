"""HTTP-контракты выпущенного прогноза и истории его проверки."""

from typing import Literal

from pydantic import BaseModel, Field


class ForecastEvaluationOut(BaseModel):
    revision: int
    actual_revision: int | None = Field(description="Версия телеметрии целевой смены. Для старых оценок неизвестна.")
    status: Literal["deferred", "evaluated"]
    actual_good: int | None
    abs_error: int | None
    in_range: bool | None
    reason: str | None
    evaluated_at: str


class ForecastOut(BaseModel):
    id: str
    run_id: str
    issued_at: str
    cutoff: str
    target_shift: str
    target_start: str
    target_end: str
    target_good: int
    target_shift_id: str | None
    model_version: str
    predicted_good: int
    range_low: int
    range_high: int
    n_observations: int
    basis: dict
    evaluation: ForecastEvaluationOut | None = Field(description="Последняя оценка, доступная к часам прогона.")
    evaluation_history: list[ForecastEvaluationOut] = Field(description="Все оценки по возрастанию версии.")


class ForecastViewOut(BaseModel):
    as_of: str
    observations: list[dict]
    forecasts: list[ForecastOut]
    current: ForecastOut | None
    summary: dict
    history_needed: int
    min_history: int
    model_version: str
    factors: list[dict]


class ForecastGroupOut(BaseModel):
    run: dict
    forecasts: list[ForecastOut]


class ForecastListOut(BaseModel):
    data: list[ForecastGroupOut]


class ForecastDetailOut(BaseModel):
    run: dict
    forecast: ForecastOut
    view: ForecastViewOut
