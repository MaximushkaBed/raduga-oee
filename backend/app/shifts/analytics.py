"""Дашборд аналитики: причины остановок в минутах, когда случаются остановки, итоги по сменам и станкам.

Чистые расчёты без БД, HTTP и прав (контракт import-linter вместе с metrics и history). Вход — ShiftIn смен
и их итоги metrics.compute; выборку и права делает app.reporting.dashboard.

Правила предметной области:
- Причина остановки берётся в порядке доверия: подтверждённое решение мастера → предложение ИИ →
  «не разобрано». Происхождение (origin) всегда в ответе: предложение ИИ не выдаётся за решение мастера.
- Минуты остановки — плановые секунды STOP за вычетом перерывов, как в OEE и в учёте причин
  (metrics.planned_stop_seconds), поэтому сумма причин совпадает с простоем на других экранах.
- Неизвестное не равно нулю: неполные смены не входят в итоговые OEE и выполнение, NO_SIGNAL считается
  отдельно от простоя.
- Итоговый OEE за период — среднее, взвешенное по плановому времени, а не среднее процентов:
  смена в 4 часа не должна весить как смена в 12.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import timedelta

from app.shifts import metrics

ORIGINS = ("master", "ai", "unreviewed")
UNREVIEWED = "unreviewed"


def stop_parts(shift: metrics.ShiftIn, causes: dict[str, tuple[str, str]]) -> list[dict]:
    """Каждая остановка смены: категория, происхождение и плановые секунды.

    causes — запись STOP → (категория, origin) для разобранных или предложенных ИИ; остальные —
    «не разобрано». Незакрытая остановка считается до горизонта наблюдения, как в OEE.
    """
    window = metrics.Interval(shift.start, shift.horizon)
    parts = []
    for state in shift.states:
        if state.state != "STOP":
            continue
        seconds = metrics.planned_stop_seconds(
            metrics.Interval(state.start, state.end or window.end), window, shift.breaks
        )
        category, origin = causes.get(state.record_id, (UNREVIEWED, UNREVIEWED))
        parts.append({"record_id": state.record_id, "category": category, "origin": origin, "seconds": seconds})
    return parts


def pareto(parts_by_shift: list[tuple[str, list[dict]]]) -> dict:
    """Причины по убыванию минут с накопленной долей. Пара (категория, origin) — отдельная строка Pareto.

    «Поломка» по решению мастера и «Поломка» по предложению ИИ не складываются: у первой вес решения,
    у второй — гипотезы, и экран должен показать это различие.
    """
    acc: dict[tuple[str, str], dict] = {}
    for shift_id, parts in parts_by_shift:
        for p in parts:
            key = (p["category"], p["origin"])
            item = acc.setdefault(
                key, {"category": key[0], "origin": key[1], "seconds": 0.0, "events": 0, "shift_ids": []}
            )
            item["seconds"] += p["seconds"]
            item["events"] += 1
            if shift_id not in item["shift_ids"]:
                item["shift_ids"].append(shift_id)
    total = sum(i["seconds"] for i in acc.values())
    # «не разобрано» — последним при равенстве: известные причины важнее для решения, что чинить
    items = sorted(acc.values(), key=lambda i: (-i["seconds"], i["origin"] == UNREVIEWED, i["category"]))
    running = 0.0
    for item in items:
        running += item["seconds"]
        item["share"] = item["seconds"] / total if total else None
        item["cumulative_share"] = running / total if total else None
    return {"total_seconds": total, "items": items}


def weighted_oee(calcs: list[dict]) -> float | None:
    """OEE за период по полным сменам, взвешенный по плановому времени; нет полных смен — None."""
    rows = [c for c in calcs if c["complete"] and c["oee"] is not None and c["planned_seconds"]]
    planned = sum(c["planned_seconds"] for c in rows)
    return sum(c["oee"] * c["planned_seconds"] for c in rows) / planned if planned else None


def fulfillment(calcs: list[dict]) -> float | None:
    """Выполнение задания за период по полным сменам: сумма годных к сумме заданий.

    Смена без задания (target_good = 0) в итог не входит: её годные завысили бы процент — посменный
    metrics.compute для неё тоже даёт None.
    """
    rows = [c for c in calcs if c["complete"] and c["good"] is not None and c["target_good"] > 0]
    target = sum(c["target_good"] for c in rows)
    return sum(c["good"] for c in rows) / target if target else None


def reject_share(calcs: list[dict]) -> float | None:
    """Доля брака за период по полным сменам: брак к выпуску."""
    rows = [c for c in calcs if c["complete"] and c["produced"]]
    produced = sum(c["produced"] for c in rows)
    return sum(c["rejected"] for c in rows) / produced if produced else None


def totals(calcs: list[dict], parts: list[list[dict]]) -> dict:
    """Ряд KPI дашборда. Простой и «без связи» — по всем сменам (это известные интервалы), итоги — по полным."""
    unreviewed = sum(p["seconds"] for shift_parts in parts for p in shift_parts if p["origin"] == UNREVIEWED)
    ai_only = sum(p["seconds"] for shift_parts in parts for p in shift_parts if p["origin"] == "ai")
    return {
        "shifts": len(calcs),
        "complete_shifts": sum(1 for c in calcs if c["complete"]),
        "oee": weighted_oee(calcs),
        "fulfillment": fulfillment(calcs),
        "reject_share": reject_share(calcs),
        "stop_seconds": sum(c["stop_seconds"] for c in calcs),
        "unreviewed_stop_seconds": unreviewed,
        # предложение ИИ — ещё не решение: экран не должен говорить «у всех остановок есть причина»
        "ai_stop_seconds": ai_only,
        "no_signal_seconds": sum(c["no_signal_seconds"] for c in calcs),
    }


def stop_seconds_by_hour(shift: metrics.ShiftIn, hours: int) -> list[float]:
    """Плановые секунды STOP в каждом часе от начала смены — строка тепловой карты.

    Те же правила, что у простоя и Pareto (metrics.planned_stop_seconds): перерывы вычитаются, открытая
    остановка обрезается на горизонте, поэтому сумма строки равна простою смены.
    """
    out = [0.0] * hours
    for state in shift.states:
        if state.state != "STOP":
            continue
        stop = metrics.Interval(state.start, state.end or shift.horizon)
        for h in range(hours):
            start = shift.start + timedelta(hours=h)
            end = min(start + timedelta(hours=1), shift.horizon)
            if end > start:
                out[h] += metrics.planned_stop_seconds(stop, metrics.Interval(start, end), shift.breaks)
    return out


def top_causes(parts_by_shift: list[tuple[str, list[dict]]], limit: int = 3) -> list[dict]:
    """Главные причины станка — первые строки его Pareto."""
    return pareto(parts_by_shift)["items"][:limit]


def group_by_machine(machines: list[str]) -> dict[str, list[int]]:
    """Индексы смен каждого станка в исходном порядке (по началу смены)."""
    out: defaultdict[str, list[int]] = defaultdict(list)
    for i, m in enumerate(machines):
        out[m].append(i)
    return dict(out)
