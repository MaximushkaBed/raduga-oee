"""Публичные контракты шагов учебных разборов S01 и S10."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Id = Annotated[str, StringConstraints(min_length=1, max_length=36, pattern=r"^[^\x00]+$")]


class StartTour(BaseModel):
    """Сотрудник указывает рабочую организацию и при необходимости смену для возврата."""

    model_config = ConfigDict(extra="forbid")
    tour: Literal["s01", "s10"]
    organization: Annotated[str, StringConstraints(min_length=1, max_length=64, pattern=r"^[^\x00]+$")] | None = None
    return_shift_id: Id | None = None
    restart_from: Id | None = None


class SessionView(BaseModel):
    """Данные для открытия текущего шага и адреса записей только из учебного источника."""

    id: str
    tour: Literal["s01", "s10"]
    dataset_version: str
    expires_at: datetime
    source_id: str
    shift_id: str
    event_id: str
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


class SignalGap(BaseModel):
    """Происхождение интервала без связи в CSV учебной копии."""

    filename: str
    row: int
    payload: dict[str, str]


class TourOverview(BaseModel):
    """Показатели учебного разбора из серверного расчёта выбранной смены."""

    shift_id: str
    machine: str
    good: int | None
    target_good: int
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
