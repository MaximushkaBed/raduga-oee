"""Ретроспективная проверка базового прогноза по сопоставимым сменам одного станка и архива."""

import logging
from collections import defaultdict

from sqlalchemy.orm import Session

from app.db.crud.shifts import recent_for_machine
from app.db.models.equipment import Machine
from app.db.models.sources import DataSource
from app.forecasts.baseline import MODEL_VERSION, ShiftPlan, predict
from app.forecasts.verification import ForecastSummary, PlanCheck, check_output
from app.observability import log_event
from app.reporting.machine_outlook import comparable_setup
from app.shifts.metrics import compute
from app.shifts.queries import shift_summary_inputs


def archive_forecast_check(db: Session, machine: Machine, source: DataSource, limit: int) -> dict:
    """Проверяет последовательные цели в выбранном окне. Входы каждой цели заканчиваются до её старта."""
    shifts = recent_for_machine(db, machine.id, source.id, limit)
    histories = defaultdict(list)
    checks = []
    evaluations = []
    for shift, inp in shift_summary_inputs(db, source, list(reversed(shifts))):
        history = histories[comparable_setup(shift)]
        plan = ShiftPlan(shift.external_id, shift.start, shift.end, shift.target_good)
        prediction = predict(history, plan, shift.start)
        calc = compute(inp)
        actual = calc["good"] if calc["complete"] else None
        if prediction is not None:
            predicted = prediction["predicted_good"]
            plan_check = PlanCheck(predicted, shift.target_good)
            error, in_range = check_output(predicted, prediction["range_low"], prediction["range_high"], actual)
            evaluation = {
                "abs_error": error,
                "in_range": in_range,
                "shortfall_outcome": plan_check.outcome(actual),
            }
            checks.append(
                {
                    "shift": shift.external_id,
                    "shift_id": shift.id,
                    "cutoff": shift.start.isoformat(),
                    "target_good": shift.target_good,
                    "inputs": prediction["basis"]["inputs"],
                    "predicted_good": predicted,
                    "range_low": prediction["range_low"],
                    "range_high": prediction["range_high"],
                    "actual_good": actual,
                    "shortfall_warning": plan_check.warning,
                    "incomplete_reasons": calc["incomplete_reasons"],
                    **evaluation,
                }
            )
            evaluations.append({"status": "evaluated" if calc["complete"] else "deferred", **evaluation})
        history.append(
            {
                "shift": shift.external_id,
                "start": shift.start,
                "end": shift.end,
                "good": actual,
                "complete": calc["complete"],
            }
        )
    summary = ForecastSummary.from_evaluations(evaluations)
    log_event(
        logging.getLogger(__name__),
        logging.INFO,
        "forecast.archive_checked",
        source_id=source.id,
        shifts=len(shifts),
        evaluated=summary.evaluated,
    )
    return {
        "machine": machine.external_id,
        "source": source.slug,
        "model_version": MODEL_VERSION,
        "shifts_in_window": len(shifts),
        "insufficient_history": len(shifts) - len(checks),
        "checks": checks,
        "summary": summary,
    }
