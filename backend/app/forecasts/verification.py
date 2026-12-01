"""Проверка сохранённых прогнозов по последнему полному факту каждой целевой смены."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from typing import Literal

WarningOutcome = Literal["confirmed", "false_alarm", "missed", "correctly_clear"]


def check_output(predicted: int, low: int, high: int, actual: int | None) -> tuple[int | None, bool | None]:
    """Абсолютная ошибка в штуках и попадание в закрытый диапазон по полному факту."""
    if actual is None:
        return None, None
    return abs(actual - predicted), low <= actual <= high


@dataclass(frozen=True, slots=True)
class PlanCheck:
    """Проверяет предупреждение по точечному прогнозу и заданию, известным при выпуске."""

    predicted_good: int
    target_good: int

    @property
    def warning(self) -> bool | None:
        """При нулевом задании проверка выполнения плана не применяется."""
        return self.predicted_good < self.target_good if self.target_good > 0 else None

    def outcome(self, actual_good: int | None) -> WarningOutcome | None:
        """Сопоставляет предупреждение с годным выпуском после получения полного факта."""
        warning = self.warning
        if warning is None or actual_good is None:
            return None
        if actual_good < self.target_good:
            return "confirmed" if warning else "missed"
        return "false_alarm" if warning else "correctly_clear"


@dataclass(frozen=True, slots=True)
class WarningCounts:
    """Число проверенных предупреждений и смен без предупреждения, включая ошибки обоих видов."""

    confirmed: int
    false_alarm: int
    missed: int
    correctly_clear: int


@dataclass(frozen=True, slots=True)
class ForecastSummary:
    """Одна цель даёт один голос по последней ревизии оценки. Частота попаданий — доля от 0 до 1."""

    issued: int
    evaluated: int
    in_range: int
    deferred: int
    pending: int
    mean_abs_error: float | None
    in_range_share: float | None
    shortfall_checks: WarningCounts

    @classmethod
    def from_evaluations(cls, latest: list[dict | None]) -> ForecastSummary:
        """Учитывает последние оценки, доступные на момент чтения. Отсрочки не входят в знаменатель."""
        evaluations = [ev for ev in latest if ev is not None]
        checked = [ev for ev in evaluations if ev["status"] == "evaluated"]
        outcomes = Counter(ev["shortfall_outcome"] for ev in checked)
        in_range = sum(1 for ev in checked if ev["in_range"])
        n = len(checked)
        return cls(
            issued=len(latest),
            evaluated=n,
            in_range=in_range,
            deferred=len(evaluations) - n,
            pending=len(latest) - len(evaluations),
            mean_abs_error=sum(ev["abs_error"] for ev in checked) / n if n else None,
            in_range_share=in_range / n if n else None,
            shortfall_checks=WarningCounts(
                confirmed=outcomes["confirmed"],
                false_alarm=outcomes["false_alarm"],
                missed=outcomes["missed"],
                correctly_clear=outcomes["correctly_clear"],
            ),
        )
