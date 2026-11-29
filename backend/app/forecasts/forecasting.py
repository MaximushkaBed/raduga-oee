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

from datetime import datetime

from sqlalchemy import SQLColumnExpression, func, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.selectable import ScalarSelect

from app.db.models.forecasts import Forecast, ForecastEvaluation
from app.db.models.shifts import Cycle, Shift
from app.forecasts.baseline import MODEL_VERSION, ShiftPlan, predict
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


def evaluate_due(db: Session, run_id: str, source_id: str, at: datetime) -> None:
    """Проверка выпущенных прогнозов прогона run_id, чья целевая смена уже закончилась к моменту at.

    Факт — смена источника source_id с тем же внешним идентификатором, чьё окно пересекается с плановым
    окном прогноза и которая закрыта к at. Ошибка — абсолютная, в штуках (процентная не используется: возможен нулевой выпуск).
    Сам прогноз не меняется; результат — отдельная запись ForecastEvaluation. Без commit.
    """
    pending = db.execute(
        select(Forecast, Shift)
        .join(Shift, Shift.id == target_shift_id_at(source_id, at))
        .outerjoin(ForecastEvaluation, ForecastEvaluation.forecast_id == Forecast.id)
        .where(Forecast.run_id == run_id, ForecastEvaluation.id.is_(None), Forecast.target_end <= at)
    ).all()
    for fc, sh in pending:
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
