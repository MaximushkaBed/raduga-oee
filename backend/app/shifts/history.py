"""История станка по сменам: наложение лент состояний, разбивка по часам смены, профиль цикла и находки.

Чистые расчёты без БД, HTTP и прав (контракт import-linter вместе с metrics). Вход — ShiftIn смен одного
станка, производственные числа — из app.shifts.metrics. Наблюдение — смена; время отсчитывается от её
начала, чтобы смены разных дней накладывались друг на друга («5-й час смены», а не «13:00»).

Находка — повторяющаяся закономерность, а не причина: «без связи — в основном на 5–6-м часу смены,
в 4 сменах из 5». Порог и окно — проектные допущения команды (ниже), не статистический тест; число
смен в ответе всегда рядом, чтобы при малой выборке её не принимали за правило.
"""

from __future__ import annotations

from datetime import datetime
from statistics import median

from app.shifts import metrics

HOUR = 3600
# Ширина ячейки профиля цикла, мин: 15 минут сглаживают одиночные долгие циклы, но держат форму смены.
CYCLE_BIN_MIN = 15
# Находка: окно из двух соседних часов собирает не меньше этой доли минут состояния за все смены …
FINDING_SHARE = 0.5
# … и повторяется хотя бы в стольких сменах — одна смена закономерностью не считается.
FINDING_MIN_SHIFTS = 2
# Состояния, для которых ищем закономерность по часам смены.
FINDING_STATES = ("STOP", "NO_SIGNAL")


def _offset(t: datetime, start: datetime) -> float:
    return (t - start).total_seconds()


def timeline_offsets(shift: metrics.ShiftIn) -> list[dict]:
    """Лента состояний смены в секундах от её начала — строка растра «наложение смен»."""
    return [
        {"state": p["state"], "from_s": _offset(p["start"], shift.start), "to_s": _offset(p["end"], shift.start)}
        for p in metrics.state_timeline(shift)
    ]


def hours_in_shift(shift: metrics.ShiftIn) -> int:
    """Число часов смены (последний неполный час считается целым)."""
    return max(1, -(-int(_offset(shift.end, shift.start)) // HOUR))


def seconds_by_hour(parts: list[dict], hours: int, state: str) -> list[float]:
    """Секунды состояния в каждом часе смены: интервал на границе часа делится между часами."""
    out = [0.0] * hours
    for p in parts:
        if p["state"] != state:
            continue
        a, b = p["from_s"], p["to_s"]
        h = int(a // HOUR)
        while a < b and h < hours:
            edge = min(b, (h + 1) * HOUR)
            out[h] += edge - a
            a = edge
            h += 1
    return out


def by_hour(timelines: list[list[dict]], hours: int) -> list[dict]:
    """Разбивка по часам смены за все смены: минуты работы, остановок и без связи, в скольких сменах было."""
    rows = []
    per_state = {s: [seconds_by_hour(t, hours, s) for t in timelines] for s in ("RUN", "STOP", "NO_SIGNAL")}
    for h in range(hours):
        rows.append(
            {
                "hour": h + 1,
                "run_seconds": sum(x[h] for x in per_state["RUN"]),
                "stop_seconds": sum(x[h] for x in per_state["STOP"]),
                "no_signal_seconds": sum(x[h] for x in per_state["NO_SIGNAL"]),
                "stop_shifts": sum(1 for x in per_state["STOP"] if x[h] > 0),
                "no_signal_shifts": sum(1 for x in per_state["NO_SIGNAL"] if x[h] > 0),
            }
        )
    return rows


def findings(timelines: list[list[dict]], hours: int, shift_ids: list[str]) -> list[dict]:
    """Закономерности по часам смены: где сосредоточена большая часть остановок или потерь связи.

    Для каждого состояния берётся окно из двух соседних часов с наибольшей суммой. Находка — если окно
    собирает не меньше FINDING_SHARE всех минут состояния и состояние было в окне хотя бы в
    FINDING_MIN_SHIFTS сменах. Ничего не нашлось — пустой список, а не натянутый вывод.
    """
    out = []
    for state in FINDING_STATES:
        rows = [seconds_by_hour(t, hours, state) for t in timelines]
        total = sum(sum(r) for r in rows)
        if total <= 0:
            continue
        best_h, best_sum = 0, -1.0
        for h in range(hours):
            window = sum(r[h] + (r[h + 1] if h + 1 < hours else 0) for r in rows)
            if window > best_sum:
                best_h, best_sum = h, window
        last = min(best_h + 1, hours - 1)
        matching = [shift_id for shift_id, row in zip(shift_ids, rows, strict=True) if any(row[best_h : last + 1])]
        shifts_with = sum(1 for r in rows if sum(r) > 0)
        share = best_sum / total
        if share >= FINDING_SHARE and len(matching) >= FINDING_MIN_SHIFTS:
            out.append(
                {
                    "state": state,
                    "from_hour": best_h + 1,
                    "to_hour": last + 1,
                    "share": share,
                    "shifts_in_window": len(matching),
                    "shift_ids": matching,
                    "shifts_with_state": shifts_with,
                    "shifts_total": len(timelines),
                }
            )
    return out


def cycle_bins(shift: metrics.ShiftIn, bins: int) -> list[float | None]:
    """Средний цикл в каждой 15-минутной ячейке смены, с; без циклов в ячейке — None (простой, перерыв)."""
    sums = [0.0] * bins
    counts = [0] * bins
    width = CYCLE_BIN_MIN * 60
    for c in shift.cycles:
        i = int(_offset(c.end, shift.start) // width)
        if 0 <= i < bins:
            sums[i] += c.duration_s
            counts[i] += 1
    return [sums[i] / counts[i] if counts[i] else None for i in range(bins)]


def cycle_profile(per_shift: list[list[float | None]]) -> list[float | None]:
    """Медиана среднего цикла по сменам в каждой ячейке — общая форма смены станка."""
    if not per_shift:
        return []
    out = []
    for i in range(len(per_shift[0])):
        values = [row[i] for row in per_shift if i < len(row) and row[i] is not None]
        out.append(median(values) if values else None)
    return out
