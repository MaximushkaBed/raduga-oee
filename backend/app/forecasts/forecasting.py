"""Прозрачный прогноз годных на следующую смену и последующая проверка по факту.

Модель baseline-trend-v1: линейный тренд годных по последним (до 7) полным сменам, доступным строго
до отсечки. Неполные смены (нет связи, неполная сводка ОТК) в обучение не входят, а если неполной
оказалась целевая смена — проверка откладывается (deferred), ошибка не выдумывается.
Диапазон — по разбросу остатков истории (≈90%), это не откалиброванная вероятность.
Параметры генератора сценария в признаки не входят: прогноз видит только наблюдения.

Выпущенный прогноз (Forecast) неизменен; проверка (ForecastEvaluation) — отдельная запись после
окончания целевой смены (см. specs/backend/modules/experiments.md).
Показатели смен модуль не считает сам — берёт из metrics.compute. Горизонт — одна смена вперёд.
"""

from __future__ import annotations

import math
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.shifts import Cycle, Shift
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.shifts import metrics

MODEL_VERSION = "baseline-trend-v1"
MIN_HISTORY = 3  # меньше трёх полных смен — прогноз не выпускается
WINDOW = 7  # тренд строится по стольким последним полным сменам

# Полуширина диапазона: max(Z × стандартная ошибка прогноза, доля от прогноза, минимум в штуках).
# Нижние пороги не дают «уверенного» узкого диапазона на почти идеальной синтетике.
RANGE_Z = 1.645  # двусторонние ≈90% при нормальных остатках
RANGE_MIN_SHARE = 0.02
RANGE_MIN_UNITS = 10

# Пороги «Что влияет на прогноз»: сравниваются первые и последние смены истории.
FACTORS_MIN_HISTORY = 4
FACTORS_EDGE_SHIFTS = 3  # сколько смен с каждого края, но не больше половины истории
CYCLE_CHANGE_SHARE = 0.03  # изменение среднего цикла больше 3% — заметно
STOPS_GROWTH_RATIO = 1.3  # простой вырос больше чем на 30%…
STOPS_GROWTH_MIN_S = 300  # …и больше чем на 5 минут за смену
STABLE_GOOD_SHARE = 0.02  # годные изменились меньше чем на 2% — выпуск стабилен


def _ordinal(external_id: str) -> int:
    """Номер смены из идентификатора (D04 → 4) — ось x тренда; без цифр — 0."""
    digits = "".join(ch for ch in external_id if ch.isdigit())
    return int(digits) if digits else 0


def history(db: Session, source_id: str, cutoff: datetime) -> list[dict]:
    """Смены источника, закончившиеся не позже отсечки, с итогами metrics.compute.

    Неполные смены тоже возвращаются (complete=False и причины): predict их пропускает,
    а экран показывает их как исключённые.
    """
    # Локальный импорт: services и forecasting ссылаются друг на друга (services.forecast_view → forecasting).
    from app.shifts.queries import shift_input

    out = []
    for sh in db.scalars(select(Shift).where(Shift.source_id == source_id, Shift.end <= cutoff).order_by(Shift.start)):
        calc = metrics.compute(shift_input(db, sh, with_cycles=False))
        out.append(
            {
                "shift": sh.external_id,
                "shift_id": sh.id,
                "ordinal": _ordinal(sh.external_id),
                "start": sh.start,
                "end": sh.end,
                "target_good": sh.target_good,
                "complete": calc["complete"],
                "good": calc["good"],
                "incomplete_reasons": calc["incomplete_reasons"],
                "stop_seconds": calc["stop_seconds"],
            }
        )
    return out


def predict(hist: list[dict], target_ordinal: int) -> dict | None:
    """Прогноз годных (шт) на смену target_ordinal по МНК-тренду; None — полных смен меньше MIN_HISTORY.

    Возвращает значение, диапазон, число наблюдений и основания (какие смены вошли и какие исключены).
    """
    complete_hist = [h for h in hist if h["complete"]][-WINDOW:]
    if len(complete_hist) < MIN_HISTORY:
        return None
    xs = [h["ordinal"] for h in complete_hist]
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


def _plans(db: Session, run: SimulationRun):
    """Плановое расписание смен прогона: план известен заранее, будущие факты — нет."""
    from app.simulation import generator

    version = db.get(ScenarioVersion, run.scenario_version_id)
    return generator.schedule(version.spec, run.start_date)


def evaluate_due(db: Session, run: SimulationRun, at: datetime) -> None:
    """Проверка выпущенных прогнозов, чья целевая смена уже закончилась к моменту at.

    Ошибка — абсолютная, в штуках (процентная не используется: возможен нулевой выпуск).
    Сам прогноз не меняется; результат — отдельная запись ForecastEvaluation.
    """
    from app.shifts.queries import shift_input

    pending = db.scalars(
        select(Forecast)
        .outerjoin(ForecastEvaluation, ForecastEvaluation.forecast_id == Forecast.id)
        .where(Forecast.run_id == run.id, ForecastEvaluation.id.is_(None), Forecast.target_end <= at)
    ).all()
    for fc in pending:
        sh = db.scalar(select(Shift).where(Shift.source_id == run.source_id, Shift.external_id == fc.target_shift))
        if sh is None:
            continue
        calc = metrics.compute(shift_input(db, sh, with_cycles=False))
        if calc["complete"]:
            db.add(
                ForecastEvaluation(
                    forecast_id=fc.id,
                    status="evaluated",
                    actual_good=calc["good"],
                    abs_error=abs(calc["good"] - fc.predicted_good),
                    in_range=fc.range_low <= calc["good"] <= fc.range_high,
                    evaluated_at=at,
                )
            )
        else:
            # неполный факт не оценивается как полный: проверка откладывается, ошибка не выдумывается
            db.add(
                ForecastEvaluation(
                    forecast_id=fc.id,
                    status="deferred",
                    reason=",".join(calc["incomplete_reasons"]) or "incomplete",
                    evaluated_at=at,
                )
            )
    db.flush()


def issue_next(db: Session, run: SimulationRun, at: datetime) -> Forecast | None:
    """После закрытия смены выпускает прогноз на ближайшую следующую по расписанию (одна смена вперёд).

    Момент выпуска = отсечка входов = at; повторный вызов возвращает уже выпущенный прогноз,
    а не пересчитывает его. None — расписание закончилось или истории мало.
    """
    target = next((p for p in _plans(db, run) if p.start >= at), None)
    if target is None:
        return None
    exists = db.scalar(select(Forecast).where(Forecast.run_id == run.id, Forecast.target_shift == target.shift_id))
    if exists is not None:
        return exists
    version = db.get(ScenarioVersion, run.scenario_version_id)
    p = predict(history(db, run.source_id, at), _ordinal(target.shift_id))
    if p is None:
        return None  # мало истории: прогноз не выпускается
    fc = Forecast(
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
    db.add(fc)
    db.flush()
    return fc


def on_shift_closed(db: Session, run: SimulationRun, at: datetime) -> None:
    """Вызывается эмулятором в момент закрытия смены: сначала проверка прошлых прогнозов, затем новый."""
    evaluate_due(db, run, at)
    issue_next(db, run, at)


def factors(db: Session, source_id: str, cutoff: datetime) -> list[dict]:
    """«Что влияет на прогноз»: только по наблюдениям до отсечки, без параметров генератора.

    Сравнивает средние первых и последних полных смен истории: цикл, простой, годные;
    отдельно перечисляет неполные смены, исключённые из прогноза.
    """
    hist = history(db, source_id, cutoff)
    complete_hist = [h for h in hist if h["complete"]]
    out = []
    if len(complete_hist) >= FACTORS_MIN_HISTORY:
        ids = [h["shift_id"] for h in complete_hist]
        avg_cycle = dict(
            db.execute(
                select(Cycle.shift_id, func.avg(Cycle.duration_s))
                .where(Cycle.shift_id.in_(ids))
                .group_by(Cycle.shift_id)
            ).all()
        )
        edge = min(FACTORS_EDGE_SHIFTS, len(complete_hist) // 2)
        head, tail = complete_hist[:edge], complete_hist[-edge:]
        first = [avg_cycle[h["shift_id"]] for h in head if h["shift_id"] in avg_cycle]
        last = [avg_cycle[h["shift_id"]] for h in tail if h["shift_id"] in avg_cycle]
        if first and last:
            cycle_first, cycle_last = sum(first) / len(first), sum(last) / len(last)
            if cycle_last > cycle_first * (1 + CYCLE_CHANGE_SHARE):
                out.append(
                    {
                        "kind": "cycle_up",
                        "text": f"Растёт длительность цикла: {cycle_last:.1f} с в последних сменах против {cycle_first:.1f} с в начале. Проверьте темп и причины остановок.",
                    }
                )
            elif cycle_last < cycle_first * (1 - CYCLE_CHANGE_SHARE):
                out.append(
                    {
                        "kind": "cycle_down",
                        "text": f"Цикл ускорился: {cycle_last:.1f} с против {cycle_first:.1f} с в начале.",
                    }
                )
        stops_first = sum(h["stop_seconds"] for h in head) / edge
        stops_last = sum(h["stop_seconds"] for h in tail) / edge
        if stops_last > stops_first * STOPS_GROWTH_RATIO and stops_last - stops_first > STOPS_GROWTH_MIN_S:
            out.append(
                {
                    "kind": "stops_up",
                    "text": f"Растёт простой: {round(stops_last / 60)} мин за смену против {round(stops_first / 60)} мин в начале.",
                }
            )
        good_first = sum(h["good"] for h in head) / edge
        good_last = sum(h["good"] for h in tail) / edge
        if not out and abs(good_last - good_first) < STABLE_GOOD_SHARE * max(good_first, 1):
            out.append({"kind": "stable", "text": "Выпуск стабилен: заметного тренда в наблюдениях нет."})
    incomplete = [h["shift"] for h in hist if not h["complete"]]
    if incomplete:
        out.append(
            {"kind": "incomplete", "text": f"Смены с неполными данными исключены из прогноза: {', '.join(incomplete)}."}
        )
    return out
