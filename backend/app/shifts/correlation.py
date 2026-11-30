"""Матрица корреляций показателей по сменам — чистая статистика без БД, HTTP и прав.

Наблюдение — одна полная смена. Показатели берутся из app.shifts.metrics, здесь они не пересчитываются.
В матрицу входят только величины, не зависящие от изделия: доли (OEE и его составляющие, выполнение
задания) и минуты. Штуки разных изделий сравнивать нельзя (то же правило, что в сводке руководителя).

Метод — коэффициент Пирсона с попарным исключением пропусков: у каждой ячейки своё число смен n.
Неизвестное остаётся None с кодом причины, а не 0:
- too_few_shifts — пар меньше MIN_SHIFTS, коэффициент по ним случаен;
- constant — показатель не менялся, корреляция не определена (деление на нулевой разброс).

Корреляция показывает совместное изменение, а не причину. Пары, связанные формулой (OEE = A × P × Q,
доступность = работа / план), помечены definitional, чтобы их не принимали за находку.
"""

from __future__ import annotations

from dataclasses import dataclass
from math import sqrt

from app.shifts import metrics

# Меньше пяти точек — две-три случайные смены дают |r| около 1. Порог команды, не статистический тест.
MIN_SHIFTS = 5

SECONDS_PER_MINUTE = 60


@dataclass(frozen=True)
class Metric:
    """Показатель матрицы: ключ ответа, русское название и единица для подписи."""

    key: str
    title: str
    unit: str


METRICS: tuple[Metric, ...] = (
    Metric("oee", "OEE", "доля"),
    Metric("availability", "Доступность", "доля"),
    Metric("performance", "Производительность", "доля"),
    Metric("quality", "Качество", "доля"),
    Metric("fulfillment", "Выполнение задания", "доля"),
    Metric("stop_minutes", "Простой", "мин"),
    Metric("stop_count", "Остановки", "шт"),
    Metric("slowdown_minutes", "Потери на замедлениях", "мин"),
)

# Пары, связанные расчётной формулой (calculations_and_data.md): высокая |r| здесь ожидаема.
DEFINITIONAL: frozenset[frozenset[str]] = frozenset(
    {
        frozenset({"oee", "availability"}),
        frozenset({"oee", "performance"}),
        frozenset({"oee", "quality"}),
        frozenset({"availability", "stop_minutes"}),
    }
)


def shift_features(shift: metrics.ShiftIn) -> tuple[dict[str, float | None] | None, list[str]]:
    """Показатели одной смены для матрицы или (None, причины), если смена неполная.

    Неполная смена не входит в матрицу целиком: её OEE неизвестен, а простой без NO_SIGNAL
    занижен — смешивать такие точки с полными нельзя.
    """
    calc = metrics.compute(shift)
    if not calc["complete"]:
        return None, list(calc["incomplete_reasons"])
    episodes = metrics.slowdown_episodes(shift)
    return {
        "oee": calc["oee"],
        "availability": calc["availability"],
        # производительность None при нулевой работе — такая смена выпадает только из своих пар
        "performance": calc["performance"],
        "quality": calc["quality"],
        "fulfillment": calc["fulfillment"],
        "stop_minutes": calc["stop_seconds"] / SECONDS_PER_MINUTE,
        "stop_count": float(sum(1 for st in shift.states if st.state == "STOP")),
        "slowdown_minutes": sum(e["loss_seconds"] for e in episodes) / SECONDS_PER_MINUTE,
    }, []


def pearson(xs: list[float], ys: list[float]) -> tuple[float | None, str | None]:
    """Коэффициент Пирсона двух равных по длине рядов или (None, причина)."""
    n = len(xs)
    if n < MIN_SHIFTS:
        return None, "too_few_shifts"
    # Среднее повторяющейся дроби может отличаться от неё из-за округления суммы.
    if min(xs) == max(xs) or min(ys) == max(ys):
        return None, "constant"
    mx, my = sum(xs) / n, sum(ys) / n
    dx = [x - mx for x in xs]
    dy = [y - my for y in ys]
    sxx = sum(d * d for d in dx)
    syy = sum(d * d for d in dy)
    if sxx == 0 or syy == 0:
        return None, "constant"
    r = sum(a * b for a, b in zip(dx, dy, strict=True)) / sqrt(sxx * syy)
    # погрешность округления может дать 1.0000000000000002 — коэффициент по определению в [-1, 1]
    return max(-1.0, min(1.0, r)), None


def matrix(rows: list[dict[str, float | None]]) -> list[list[dict]]:
    """Квадратная матрица по METRICS: ячейка — r, число смен n, причина пустоты и признак связи по формуле.

    Пропуск (None) исключает смену только из пар с этим показателем.
    """
    cells: list[list[dict]] = []
    for a in METRICS:
        line = []
        for b in METRICS:
            pairs = [(row[a.key], row[b.key]) for row in rows if row[a.key] is not None and row[b.key] is not None]
            r, reason = pearson([p[0] for p in pairs], [p[1] for p in pairs])
            line.append(
                {
                    "r": r,
                    "n": len(pairs),
                    "reason": reason,
                    "definitional": frozenset({a.key, b.key}) in DEFINITIONAL,
                }
            )
        cells.append(line)
    return cells
