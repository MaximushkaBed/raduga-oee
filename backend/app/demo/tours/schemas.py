"""Публичные контракты личных учебных сессий и доступных на каждом шаге материалов."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.reporting.schemas import EpisodeOut
from app.shifts.cycle_modes import CycleModes, UnavailableCycleModes

Id = Annotated[str, StringConstraints(min_length=1, max_length=36, pattern=r"^[^\x00]+$")]
TourKind = Literal["s01", "s10", "days21"]


class StartTour(BaseModel):
    """Сотрудник указывает рабочую организацию и при необходимости смену для возврата."""

    model_config = ConfigDict(extra="forbid")
    tour: TourKind
    organization: Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[^\x00]+$")] | None = None
    return_shift_id: Id | None = None
    restart_from: Id | None = None


class SessionView(BaseModel):
    """Данные для открытия текущего шага и адреса записей только из учебного источника."""

    id: str
    tour: TourKind
    dataset_version: str
    expires_at: datetime
    source_id: str
    shift_id: str | None
    event_id: str | None
    current_step: int
    completed_steps: int
    steps: list[str]
    completed: bool
    can_complete_step: bool


class ReturnContext(BaseModel):
    """Сервер проверяет доступ при выходе, ссылка на рабочую смену может потерять актуальность."""

    screen: Literal["help", "shift", "organizations"]
    organization: str | None = None
    shift_id: str | None = None


class CompleteStep(BaseModel):
    """На шаге решения клиент предъявляет версию, которую увидел после сохранения."""

    model_config = ConfigDict(extra="forbid")
    decision_revision: int | None = Field(default=None, ge=1)
    quality_scope: Literal["whole_shift", "observed_cycles_only"] | None = None


class ExampleConditions(BaseModel):
    """Закреплённые условия воспроизводимого учебного прогона."""

    machine: str
    days: int
    seed: int
    target_good: int
    description: str


class ExampleShift(BaseModel):
    """В историю прогноза попадают только смены, завершённые к отсечке."""

    shift: str
    good: int
    end: datetime


class ExampleForecast(BaseModel):
    """Выпущенный прогноз сохраняет отсечку и смены, послужившие основанием."""

    target_shift: str
    target_start: datetime
    cutoff: datetime
    predicted_good: int
    range_low: int
    range_high: int
    model_version: str
    input_shifts: list[str]


class ExampleEvaluation(BaseModel):
    """Проверка по выпуску доступна после завершения целевой смены."""

    actual_good: int
    abs_error: int
    in_range: bool
    evaluated_at: datetime


class ForecastExample(BaseModel):
    """Материал одного доступного шага тура «21 день» из закреплённого примера."""

    step: int
    conditions: ExampleConditions
    history: list[ExampleShift]
    forecast: ExampleForecast | None
    evaluation: ExampleEvaluation | None


class SignalGap(BaseModel):
    """Происхождение интервала без связи в CSV учебной копии."""

    filename: str
    row: int
    payload: dict[str, str]


class TourLosses(BaseModel):
    """Потери выпуска относительно теоретического максимума смены, в изделиях."""

    max_units: float
    stops_units: float
    slowdown_units: float
    scrap_units: int
    total_units: float


class TourOverview(BaseModel):
    """Показатели учебного разбора из серверного расчёта выбранной смены."""

    shift_id: str
    machine: str
    good: int | None
    target_good: int
    shortfall: int | None
    losses: TourLosses | None
    slowdown_episodes: list[EpisodeOut]
    cycle_modes: CycleModes | UnavailableCycleModes
    stop_seconds: float | None
    oee: float | None
    incomplete_reasons: list[str]
    pending_events: int
    quality_scope: str | None
    observed_good: int | None
    no_signal_seconds: float
    coverage: float | None
    fulfillment: float | None
    signal_gap: SignalGap | None
