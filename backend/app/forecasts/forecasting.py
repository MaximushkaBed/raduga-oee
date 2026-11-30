"""Прозрачный прогноз годных на следующую смену и последующая проверка по факту.

Модель baseline-trend-v1: линейный тренд годных по последним (до 7) полным сменам, доступным строго
до отсечки. Неполные смены (нет связи, неполная сводка ОТК) в обучение не входят, а если неполной
оказалась целевая смена — проверка откладывается (deferred), ошибка не выдумывается.
Диапазон — по разбросу остатков истории (≈90%), это не откалиброванная вероятность.

Границы модуля: он не знает ни генератора, ни сценариев, ни моделей симулятора. Вызывающий явно
передаёт план следующей смены (ShiftPlan), отсечку и историю наблюдений, а прогноз привязывает к своему
run_id. Поэтому параметры генератора в признаки попасть не могут: прогноз видит только принятые факты
источника и заранее известный план (ADR-0011). Идентификаторы смен — произвольные строки: ось тренда —
порядок смен во времени, а не цифры в идентификаторе.

Выпущенный прогноз (Forecast) неизменен; проверка (ForecastEvaluation) — отдельная запись после
окончания целевой смены (см. specs/backend/modules/experiments.md).
Показатели смен модуль не считает сам — берёт из metrics.compute. Горизонт — одна смена вперёд.
Commit делает вызывающий: выпуск и проверка идут в его транзакции вместе с приёмом событий.
"""

from __future__ import annotations

import logging
from datetime import datetime

from sqlalchemy import SQLColumnExpression, func, or_, select
from sqlalchemy.orm import Session, aliased
from sqlalchemy.sql.selectable import ScalarSelect

from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.shifts import Cycle, Shift
from app.forecasts.baseline import MODEL_VERSION, ShiftPlan, predict
from app.observability import log_event
from app.shifts import metrics
from app.shifts.queries import shift_input

# Пороги «Что влияет на прогноз»: сравниваются первые и последние смены истории.
FACTORS_MIN_HISTORY = 4
FACTORS_EDGE_SHIFTS = 3  # сколько смен с каждого края, но не больше половины истории
CYCLE_CHANGE_SHARE = 0.03  # изменение среднего цикла больше 3% — заметно
STOPS_GROWTH_RATIO = 1.3  # простой вырос больше чем на 30%…
STOPS_GROWTH_MIN_S = 300  # …и больше чем на 5 минут за смену
STABLE_GOOD_SHARE = 0.02  # годные изменились меньше чем на 2% — выпуск стабилен


def history(db: Session, source_id: str, cutoff: datetime) -> list[dict]:
    """Смены источника, закончившиеся не позже отсечки, с итогами metrics.compute, по времени начала.

    Неполные смены тоже возвращаются (complete=False и причины) и занимают свой номер: predict их
    пропускает, но разрыв на оси сохраняется; экран показывает их как исключённые.
    """
    out = []
    shifts = db.scalars(
        select(Shift).where(Shift.source_id == source_id, Shift.end <= cutoff).order_by(Shift.start, Shift.id)
    )
    for sh in shifts:
        calc = metrics.compute(shift_input(db, sh, with_cycles=False))
        out.append(
            {
                "shift": sh.external_id,
                "shift_id": sh.id,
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


def target_shift_id_at(source_id: str, at: datetime | SQLColumnExpression[datetime]) -> ScalarSelect[str]:
    """SQL-подзапрос для текущей строки Forecast: какая фактическая смена была доступна на момент проверки.

    Внешнее имя может повториться на другом станке. Исполнитель и карточка используют одинаковое
    окно и одинаковый порядок выбора, чтобы ссылка вела именно к проверенному факту.
    """
    return (
        select(Shift.id)
        .where(
            Shift.source_id == source_id,
            Shift.external_id == Forecast.target_shift,
            Shift.start < Forecast.target_end,
            Shift.end > Forecast.target_start,
            Shift.end <= at,
        )
        .order_by(Shift.start, Shift.id)
        .limit(1)
        .correlate_except(Shift)
        .scalar_subquery()
    )


def evaluate_due(db: Session, run_id: str, source_id: str, at: datetime) -> int:
    """Добавить проверку при изменении целевого факта. Вызывающая транзакция держит блокировку прогона."""
    previous = aliased(ForecastEvaluation)
    latest = (
        select(ForecastEvaluation.id)
        .where(ForecastEvaluation.forecast_id == Forecast.id)
        .order_by(ForecastEvaluation.revision.desc())
        .limit(1)
        .correlate(Forecast)
        .scalar_subquery()
    )
    target = target_shift_id_at(source_id, func.coalesce(previous.evaluated_at, at))
    rows = db.execute(
        select(Forecast, Shift, previous)
        .select_from(Forecast)
        .outerjoin(previous, previous.id == latest)
        .join(Shift, Shift.id == func.coalesce(previous.actual_shift_id, target))
        .where(
            Forecast.run_id == run_id,
            Forecast.target_end <= at,
            Shift.source_id == source_id,
            Shift.end <= at,
            or_(previous.id.is_(None), previous.actual_revision.is_distinct_from(Shift.telemetry_revision)),
        )
    ).all()
    added = []
    for forecast, shift, last in rows:
        calc = metrics.compute(shift_input(db, shift, with_cycles=False))
        good = calc["good"] if calc["complete"] else None
        reason = None if calc["complete"] else ",".join(calc["incomplete_reasons"]) or "incomplete"
        # У оценки до миграции ревизия факта неизвестна. Дублировать неизменившийся результат
        # и приписывать ему сегодняшнюю ревизию нельзя.
        if last and last.actual_revision is None and (last.actual_good, last.reason) == (good, reason):
            continue
        evaluation = ForecastEvaluation(
            forecast_id=forecast.id,
            revision=last.revision + 1 if last else 1,
            actual_shift_id=shift.id,
            actual_revision=shift.telemetry_revision,
            evaluated_at=at,
            status="evaluated" if calc["complete"] else "deferred",
            reason=reason,
            actual_good=good,
            abs_error=abs(good - forecast.predicted_good) if good is not None else None,
            in_range=forecast.range_low <= good <= forecast.range_high if good is not None else None,
        )
        db.add(evaluation)
        added.append(evaluation)
    db.flush()
    for ev in added:
        log_event(
            logging.getLogger(__name__),
            logging.INFO,
            "forecast.evaluation_prepared",
            forecast_id=ev.forecast_id,
            revision=ev.revision,
            status=ev.status,
        )
    return len(added)


def _issued(db: Session, run_id: str, plan: ShiftPlan) -> Forecast | None:
    """Уже выпущенный прогноз прогона на эту смену (уникальность в БД — run_id + target_shift)."""
    return db.scalar(select(Forecast).where(Forecast.run_id == run_id, Forecast.target_shift == plan.external_id))


def issue_next(
    db: Session,
    organization_id: str,
    run_id: str,
    plan: ShiftPlan,
    hist: list[dict],
    cutoff: datetime,
) -> Forecast | None:
    """Выпускает прогноз на смену plan по истории hist с отсечкой cutoff (одна смена вперёд). Без commit.

    Момент выпуска = отсечка входов = cutoff. Целевая смена не может начаться раньше отсечки — иначе
    часть её факта уже была бы известна (ValueError). Наблюдения, закончившиеся после отсечки,
    отбрасываются: будущее не просачивается даже при ошибке вызывающего (ADR-0009). Повторный вызов
    возвращает уже выпущенный прогноз, а не пересчитывает его. None — истории мало.
    """
    exists = _issued(db, run_id, plan)
    if exists is not None:
        return exists
    p = predict(hist, plan, cutoff)
    if p is None:
        return None  # мало истории: прогноз не выпускается
    fc = Forecast(
        organization_id=organization_id,
        run_id=run_id,
        issued_at=cutoff,
        cutoff=cutoff,
        target_shift=plan.external_id,
        target_start=plan.start,
        target_end=plan.end,
        target_good=plan.target_good,
        model_version=MODEL_VERSION,
        **p,
    )
    db.add(fc)
    db.flush()
    return fc


def on_shift_closed(
    db: Session,
    organization_id: str,
    run_id: str,
    source_id: str,
    cutoff: datetime,
    next_plan: ShiftPlan | None,
) -> Forecast | None:
    """Момент закрытия смены: сначала проверка прошлых прогнозов, затем прогноз на next_plan. Без commit.

    История берётся из источника source_id строго до cutoff. next_plan=None — плановых смен больше нет,
    выпускать нечего. Возвращает выпущенный (или выпущенный ранее) прогноз либо None.
    """
    evaluate_due(db, run_id, source_id, cutoff)
    if next_plan is None:
        return None
    return issue_next(db, organization_id, run_id, next_plan, history(db, source_id, cutoff), cutoff)


def factors(db: Session, hist: list[dict]) -> list[dict]:
    """«Что влияет на прогноз»: только по наблюдениям до отсечки, без параметров генератора.

    Сравнивает средние первых и последних полных смен истории: цикл, простой, годные;
    отдельно перечисляет неполные смены, исключённые из прогноза.
    """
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
