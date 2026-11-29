"""Прозрачный прогноз годных на следующую смену и последующая проверка по факту.

Модель baseline-trend-v1: линейный тренд годных по последним (до 7) полным сменам, доступным строго
до отсечки. Неполные смены (нет связи, неполная сводка ОТК) в обучение не входят и проверку не проходят.
Диапазон — по разбросу остатков истории (≈90%), это не откалиброванная вероятность.
Параметры генератора сценария в признаки не входят: прогноз видит только наблюдения.
"""

from __future__ import annotations

import math
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import metrics
from . import models as m

MODEL_VERSION = "baseline-trend-v1"
MIN_HISTORY = 3
WINDOW = 7


def _ordinal(external_id: str) -> int:
    digits = "".join(ch for ch in external_id if ch.isdigit())
    return int(digits) if digits else 0


def history(db: Session, source_id: str, cutoff: datetime) -> list[dict]:
    """Смены источника, закончившиеся не позже отсечки, с итогом по полным данным."""
    from .services import shift_input  # локальный импорт: services импортирует этот модуль косвенно через emulator

    out = []
    for sh in db.scalars(
        select(m.Shift).where(m.Shift.source_id == source_id, m.Shift.end <= cutoff).order_by(m.Shift.start)
    ):
        c = metrics.compute(shift_input(db, sh, with_cycles=False))
        out.append(
            {
                "shift": sh.external_id,
                "shift_id": sh.id,
                "ordinal": _ordinal(sh.external_id),
                "start": sh.start,
                "end": sh.end,
                "target_good": sh.target_good,
                "complete": c["complete"],
                "good": c["good"],
                "incomplete_reasons": c["incomplete_reasons"],
                "stop_seconds": c["stop_seconds"],
            }
        )
    return out


def predict(hist: list[dict], target_ordinal: int) -> dict | None:
    comp = [h for h in hist if h["complete"]][-WINDOW:]
    if len(comp) < MIN_HISTORY:
        return None
    xs = [h["ordinal"] for h in comp]
    ys = [h["good"] for h in comp]
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys, strict=False)) / sxx if sxx else 0.0
    intercept = my - slope * mx
    pred = intercept + slope * target_ordinal
    resid = [y - (intercept + slope * x) for x, y in zip(xs, ys, strict=False)]
    sd = math.sqrt(sum(r * r for r in resid) / (n - 2)) if n > 2 else 0.0
    spread = sd * math.sqrt(1 + 1 / n + ((target_ordinal - mx) ** 2 / sxx if sxx else 0))
    half = max(1.645 * spread, 0.02 * max(pred, 0), 10)
    pred = max(pred, 0)
    return {
        "predicted_good": int(round(pred)),
        "range_low": int(max(0, round(pred - half))),
        "range_high": int(round(pred + half)),
        "n_observations": n,
        "basis": {
            "method": f"Линейный тренд годных по {n} последним полным сменам до отсечки",
            "inputs": [h["shift"] for h in comp],
            "slope_per_shift": slope,
            "residual_sd": sd,
            "excluded_incomplete": [h["shift"] for h in hist if not h["complete"]],
        },
    }


def _plans(db: Session, run: m.SimulationRun):
    from . import generator

    version = db.get(m.ScenarioVersion, run.scenario_version_id)
    return generator.schedule(version.spec, run.start_date)


def evaluate_due(db: Session, run: m.SimulationRun, at: datetime) -> None:
    """Проверка выпущенных прогнозов, чья целевая смена уже закончилась к моменту at."""
    from .services import shift_input

    pending = db.scalars(
        select(m.Forecast)
        .outerjoin(m.ForecastEvaluation, m.ForecastEvaluation.forecast_id == m.Forecast.id)
        .where(m.Forecast.run_id == run.id, m.ForecastEvaluation.id.is_(None), m.Forecast.target_end <= at)
    ).all()
    for f in pending:
        sh = db.scalar(select(m.Shift).where(m.Shift.source_id == run.source_id, m.Shift.external_id == f.target_shift))
        if sh is None:
            continue
        c = metrics.compute(shift_input(db, sh, with_cycles=False))
        if c["complete"]:
            err = abs(c["good"] - f.predicted_good)
            db.add(
                m.ForecastEvaluation(
                    forecast_id=f.id,
                    status="evaluated",
                    actual_good=c["good"],
                    abs_error=err,
                    in_range=f.range_low <= c["good"] <= f.range_high,
                    evaluated_at=at,
                )
            )
        else:
            # неполный факт не оценивается как полный: проверка откладывается, ошибка не выдумывается
            db.add(
                m.ForecastEvaluation(
                    forecast_id=f.id,
                    status="deferred",
                    reason=",".join(c["incomplete_reasons"]) or "incomplete",
                    evaluated_at=at,
                )
            )
    db.flush()


def issue_next(db: Session, run: m.SimulationRun, at: datetime) -> m.Forecast | None:
    """После закрытия смены выпускает прогноз на ближайшую следующую по расписанию (одна смена вперёд)."""
    target = next((p for p in _plans(db, run) if p.start >= at), None)
    if target is None:
        return None
    exists = db.scalar(
        select(m.Forecast).where(m.Forecast.run_id == run.id, m.Forecast.target_shift == target.shift_id)
    )
    if exists is not None:
        return exists
    version = db.get(m.ScenarioVersion, run.scenario_version_id)
    p = predict(history(db, run.source_id, at), _ordinal(target.shift_id))
    if p is None:
        return None  # мало истории: прогноз не выпускается
    f = m.Forecast(
        organization_id=run.organization_id,
        run_id=run.id,
        issued_at=at,
        cutoff=at,
        target_shift=target.shift_id,
        target_start=target.start,
        target_end=target.end,
        target_good=int(version.spec["baseline"]["target_good"]),
        model_version=MODEL_VERSION,
        **p,
    )
    db.add(f)
    db.flush()
    return f


def on_shift_closed(db: Session, run: m.SimulationRun, at: datetime) -> None:
    evaluate_due(db, run, at)
    issue_next(db, run, at)


def factors(db: Session, source_id: str, cutoff: datetime) -> list[dict]:
    """«Что влияет на прогноз»: только по наблюдениям до отсечки, без параметров генератора."""
    hist = history(db, source_id, cutoff)
    comp = [h for h in hist if h["complete"]]
    out = []
    if len(comp) >= 4:
        ids = [h["shift_id"] for h in comp]
        avg = dict(
            db.execute(
                select(m.Cycle.shift_id, func.avg(m.Cycle.duration_s))
                .where(m.Cycle.shift_id.in_(ids))
                .group_by(m.Cycle.shift_id)
            ).all()
        )
        k = min(3, len(comp) // 2)
        first = [avg[h["shift_id"]] for h in comp[:k] if h["shift_id"] in avg]
        last = [avg[h["shift_id"]] for h in comp[-k:] if h["shift_id"] in avg]
        if first and last:
            a, b = sum(first) / len(first), sum(last) / len(last)
            if b > a * 1.03:
                out.append(
                    {
                        "kind": "cycle_up",
                        "text": f"Растёт длительность цикла: {b:.1f} с в последних сменах против {a:.1f} с в начале. Проверьте темп и причины остановок.",
                    }
                )
            elif b < a * 0.97:
                out.append({"kind": "cycle_down", "text": f"Цикл ускорился: {b:.1f} с против {a:.1f} с в начале."})
        s_first = sum(h["stop_seconds"] for h in comp[:k]) / k
        s_last = sum(h["stop_seconds"] for h in comp[-k:]) / k
        if s_last > s_first * 1.3 and s_last - s_first > 300:
            out.append(
                {
                    "kind": "stops_up",
                    "text": f"Растёт простой: {round(s_last / 60)} мин за смену против {round(s_first / 60)} мин в начале.",
                }
            )
        g_first = sum(h["good"] for h in comp[:k]) / k
        g_last = sum(h["good"] for h in comp[-k:]) / k
        if not out and abs(g_last - g_first) < 0.02 * max(g_first, 1):
            out.append({"kind": "stable", "text": "Выпуск стабилен: заметного тренда в наблюдениях нет."})
    incomplete = [h["shift"] for h in hist if not h["complete"]]
    if incomplete:
        out.append(
            {"kind": "incomplete", "text": f"Смены с неполными данными исключены из прогноза: {', '.join(incomplete)}."}
        )
    return out
