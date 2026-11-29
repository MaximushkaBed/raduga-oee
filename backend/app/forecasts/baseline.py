"""Линейный прогноз выпуска на одну смену по наблюдениям к заданной отсечке."""

import math
from dataclasses import dataclass
from datetime import datetime

MODEL_VERSION = "baseline-trend-v1"
MIN_HISTORY = 3  # меньше трёх полных смен — прогноз не выпускается
WINDOW = 7  # тренд строится по стольким последним полным сменам

# Полуширина диапазона: max(Z × стандартная ошибка прогноза, доля от прогноза, минимум в штуках).
# Нижние пороги не дают «уверенного» узкого диапазона на почти идеальной синтетике.
RANGE_Z = 1.645  # двусторонние ≈90% при нормальных остатках
RANGE_MIN_SHARE = 0.02
RANGE_MIN_UNITS = 10


@dataclass(frozen=True)
class ShiftPlan:
    """План следующей смены, известный до её начала: внешний идентификатор, окно и задание (штуки).

    Откуда взят план (расписание прогона, импорт плана) — забота вызывающего; исходов смены здесь нет.
    """

    external_id: str
    start: datetime
    end: datetime
    target_good: int


def predict(history: list[dict], plan: ShiftPlan, cutoff: datetime) -> dict | None:
    """Прогноз годных на плановую смену по последним полным наблюдениям к отсечке.

    Возвращает значение, диапазон, число наблюдений и основания (какие смены вошли и какие исключены).
    """
    if plan.start < cutoff or plan.end <= plan.start:
        raise ValueError("Для прогноза нужна следующая смена с положительной длительностью.")
    hist = sorted((h for h in history if h["end"] <= cutoff), key=lambda h: (h["start"], h["shift"]))
    # Неполная смена занимает своё место на оси времени, но в подбор тренда не входит.
    samples = [(i, h) for i, h in enumerate(hist) if h["complete"]][-WINDOW:]
    target_ordinal = len(hist)
    complete_hist = [h for _, h in samples]
    if len(complete_hist) < MIN_HISTORY:
        return None
    xs = [i for i, _ in samples]
    ys = [h["good"] for h in complete_hist]
    n = len(xs)
    mean_x, mean_y = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mean_x) ** 2 for x in xs)
    slope = sum((x - mean_x) * (y - mean_y) for x, y in zip(xs, ys, strict=False)) / sxx if sxx else 0.0
    intercept = mean_y - slope * mean_x
    pred = intercept + slope * target_ordinal
    resid = [y - (intercept + slope * x) for x, y in zip(xs, ys, strict=False)]
    # Оценка σ остатков с n − 2 степенями свободы (две оценены: наклон и сдвиг).
    residual_sd = math.sqrt(sum(r * r for r in resid) / (n - 2)) if n > 2 else 0.0
    # Стандартная ошибка прогноза нового наблюдения: σ·√(1 + 1/n + (x₀ − x̄)² / Sxx).
    leverage = (target_ordinal - mean_x) ** 2 / sxx if sxx else 0
    pred_se = residual_sd * math.sqrt(1 + 1 / n + leverage)
    half_width = max(RANGE_Z * pred_se, RANGE_MIN_SHARE * max(pred, 0), RANGE_MIN_UNITS)
    pred = max(pred, 0)  # отрицательный выпуск невозможен; диапазон уже посчитан от исходной оценки
    return {
        "predicted_good": int(round(pred)),
        "range_low": int(max(0, round(pred - half_width))),
        "range_high": int(round(pred + half_width)),
        "n_observations": n,
        "basis": {
            "method": f"Линейный тренд годных по {n} последним полным сменам до отсечки",
            "inputs": [h["shift"] for h in complete_hist],
            "slope_per_shift": slope,
            "residual_sd": residual_sd,
            "excluded_incomplete": [h["shift"] for h in hist if not h["complete"]],
        },
    }
