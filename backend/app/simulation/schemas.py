"""HTTP-контракты черновиков, запусков и сравнения условий."""

from pydantic import BaseModel, Field


class RunIn(BaseModel):
    """Запуск воспроизведения смены-шаблона; speed — множитель виртуальных часов (×1, ×60, ×600, ×5000)."""

    template_shift_id: str
    speed: float = 600


class CommandIn(BaseModel):
    """Команда прогону: pause, resume, speed (с новым speed), next_shift, finish."""

    action: str
    speed: float | None = None


class DraftIn(BaseModel):
    """Новый черновик сценария: станок, длительность (дни), пресет графика и описание словами."""

    name: str = Field(max_length=120)
    machine_id: str
    duration_days: int = 21
    schedule: str = "day"
    description: str = Field(default="", max_length=2000)


class DraftPatchIn(BaseModel):
    """Частичное изменение черновика; schedule / baseline / effects сливаются с текущими значениями."""

    expected_revision: int
    name: str | None = Field(default=None, max_length=120)
    duration_days: int | None = None
    description: str | None = Field(default=None, max_length=2000)
    schedule: dict | None = None
    baseline: dict | None = None
    effects: dict | None = Field(
        default=None,
        description="Условия прогона. stop_profile: mixed, none, changeover или short_failures. "
        "Задержки сырья и пропуски связи задаются отдельно.",
    )


class ScenarioRunIn(BaseModel):
    """Запуск прогона по версии сценария; seed не задан — случайный; start_date — ГГГГ-ММ-ДД."""

    speed: float = 5000
    seed: int | None = Field(default=None, ge=-(2**31), lt=2**31)
    start_date: str | None = None


class ComparisonIn(BaseModel):
    """Расчёт «без замедлений»: смена и целевой цикл (секунды; не задан — идеальный)."""

    shift_id: str
    target_cycle_s: float | None = None
