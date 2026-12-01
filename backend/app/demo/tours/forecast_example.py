"""Подготовленный прогон «21 день»: учебные события детерминированы, прогноз видит только закрытую историю."""

from datetime import datetime
from functools import lru_cache

from app.forecasts import baseline
from app.forecasts.verification import check_output
from app.shifts import metrics
from app.simulation import generator

# Условия закреплены за версией forecast/21-days-v1 и не зависят от рабочих нормативов станка.
_MACHINE = "TPA-01"
_SEED = 1101
_SPEC = {
    "duration_days": 21,
    "schedule": {"start_local": "08:00", "duration_minutes": 480, "break_offset_minutes": 230, "break_minutes": 30},
    "baseline": {"ideal_cycle_s": 30, "active_cavities": 2, "target_good": 1500},
    "effects": {"cycle_multiplier_end": 1.35, "reject_rate": 0.04, "raw_material_delays": True, "signal_gaps": False},
}
_DAYS = generator.schedule(_SPEC, "2026-11-01")


@lru_cache(maxsize=len(_DAYS))
def _good(day_index: int) -> int:
    """Компактный кеш выпуска: сырые циклы воспроизводятся один раз и освобождаются после расчёта."""
    day = _DAYS[day_index]
    rows = generator.day_rows(_SPEC, _SEED, day, _MACHINE, "Корпус", version=generator.MIXED_VERSION)
    shift = rows["shifts"][0]
    quality = rows["quality"][0]
    observed = metrics.ShiftIn(
        start=day.start,
        end=day.end,
        planned_seconds=int(shift["planned_seconds"]),
        ideal_cycle_s=float(shift["ideal_cycle_s"]),
        active_cavities=int(shift["active_cavities"]),
        target_good=int(shift["target_good"]),
        states=[
            metrics.StateIn(
                row["record_id"], datetime.fromisoformat(row["start"]), datetime.fromisoformat(row["end"]), row["state"]
            )
            for row in rows["states"]
        ],
        breaks=[
            metrics.Interval(datetime.fromisoformat(row["start"]), datetime.fromisoformat(row["end"]))
            for row in rows["planned_breaks"]
        ],
        quality=metrics.QualityIn(quality["scope"], int(quality["produced"]), int(quality["rejected"])),
        cycles_loaded=False,
    )
    summary = metrics.compute(observed)
    if not summary["complete"] or summary["good"] is None:
        raise ValueError("В закреплённом примере ожидается полная смена.")
    return summary["good"]


def example_for_step(step: int) -> dict:
    """Раскрывает данные к выбранной отсечке. Факт цели читается только на шаге проверки."""
    if not 1 <= step <= 4:
        raise ValueError("Неизвестный шаг учебного прогноза.")
    target_good = _SPEC["baseline"]["target_good"]
    output = {
        "step": step,
        "conditions": {
            "machine": _MACHINE,
            "days": len(_DAYS),
            "seed": _SEED,
            "target_good": target_good,
            "description": "Одна смена в день с 08:00 до 16:00. К завершению трёх недель базовый цикл растёт на 35%, иногда задерживается сырьё.",
        },
        "history": [],
        "forecast": None,
        "evaluation": None,
    }
    if step == 1:
        return output
    history = [
        {"shift": day.shift_id, "start": day.start, "end": day.end, "complete": True, "good": _good(day.index)}
        for day in _DAYS[:-1]
    ]
    output["history"] = [{"shift": h["shift"], "good": h["good"], "end": h["end"].isoformat()} for h in history]
    if step == 2:
        return output
    target = _DAYS[-1]
    cutoff = history[-1]["end"]
    forecast = baseline.predict(
        history, baseline.ShiftPlan(target.shift_id, target.start, target.end, target_good), cutoff
    )
    if forecast is None:
        raise ValueError("В закреплённом примере недостаточно наблюдений для прогноза.")
    output["forecast"] = {
        "target_shift": target.shift_id,
        "target_start": target.start.isoformat(),
        "cutoff": cutoff.isoformat(),
        "predicted_good": forecast["predicted_good"],
        "range_low": forecast["range_low"],
        "range_high": forecast["range_high"],
        "model_version": baseline.MODEL_VERSION,
        "input_shifts": forecast["basis"]["inputs"],
    }
    if step == 4:
        actual = _good(target.index)
        error, in_range = check_output(
            forecast["predicted_good"], forecast["range_low"], forecast["range_high"], actual
        )
        output["evaluation"] = {
            "actual_good": actual,
            "abs_error": error,
            "in_range": in_range,
            "evaluated_at": target.end.isoformat(),
        }
    return output
