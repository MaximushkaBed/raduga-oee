"""Расчёт выпуска при изменении длительности медленных циклов завершённой смены."""

from app.shifts.metrics import ShiftIn, compute, overall_equipment_effectiveness, slowdown_episodes


class ComparisonUnavailable(ValueError):
    """Причина, по которой сравнение нельзя построить по данным смены."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def without_slowdowns(shift: ShiftIn, target_cycle_s: float | None = None) -> dict:
    """Меняет длительность медленных циклов, сохраняя план, простой и фактическую долю брака.

    По умолчанию эпизоды пересчитываются на идеальный цикл. Для неполной смены
    или смены без эпизодов сравнение недоступно. Количество изделий не округляется.
    """
    calc = compute(shift)
    if not calc["complete"]:
        raise ComparisonUnavailable(
            "incomplete_shift", "Смена с неполными данными: расчёт «без замедлений» не выполняется."
        )
    # ОТК уже может подтвердить итог, пока шлюз догружает циклы. Сравнивать выпуск
    # по всей смене с вариантом, построенным по части циклов, в этот момент нельзя.
    if calc["produced"] and calc["cycles_produced"] != calc["produced"]:
        raise ComparisonUnavailable(
            "cycles_quality_mismatch", "Выпуск по циклам расходится со сводкой ОТК. Проверьте полноту поставки."
        )
    episodes = slowdown_episodes(shift)
    ideal, cavities = shift.ideal_cycle_s, shift.active_cavities
    target = float(target_cycle_s) if target_cycle_s is not None else ideal
    if not episodes:
        raise ComparisonUnavailable("no_slowdown", "В смене нет эпизодов замедления.")
    # средний цикл в эпизодах, взвешенный числом циклов, — верхняя граница целевого цикла
    slow_time_s = sum(ep["avg_duration_s"] * ep["cycles"] for ep in episodes)
    slow_avg = slow_time_s / sum(ep["cycles"] for ep in episodes)
    if not (ideal <= target <= slow_avg):
        raise ComparisonUnavailable("invalid_condition", f"Целевой цикл должен быть от {ideal:g} до {slow_avg:g} с.")
    # Эпизод уже содержит выпуск и средний цикл. Номера циклов могут иметь пропуски.
    produced_outside = calc["produced"] - sum(ep["produced"] for ep in episodes)
    if not calc["produced"]:
        raise ComparisonUnavailable("unknown_reject_rate", "В сводке ОТК нет выпуска для расчёта доли брака.")
    produced_new = produced_outside + slow_time_s / (target / cavities)
    reject_rate = calc["rejected"] / calc["produced"]
    rejected_new = produced_new * reject_rate
    good_new = produced_new - rejected_new
    ideal_per_unit = ideal / cavities  # tизд, секунды на штуку
    new = {
        "produced": produced_new,
        "rejected": rejected_new,
        "good": good_new,
        "fulfillment": good_new / shift.target_good if shift.target_good else None,
        "oee": overall_equipment_effectiveness(good_new, ideal_per_unit, calc["planned_seconds"]),
        "stop_seconds": calc["stop_seconds"],
        "reject_rate": reject_rate,
    }
    old = {k: calc[k] for k in ("produced", "rejected", "good", "fulfillment", "oee", "stop_seconds")} | {
        "reject_rate": reject_rate
    }
    return {
        "condition": {
            "slow_cycle_s": slow_avg,
            "target_cycle_s": target,
            "ideal_cycle_s": ideal,
            "episodes": len(episodes),
        },
        "kept": {
            "planned_seconds": calc["planned_seconds"],
            "run_seconds": calc["run_seconds"],
            "ideal_cycle_s": ideal,
            "active_cavities": cavities,
            "reject_rate": reject_rate,
        },
        "original": old,
        "scenario": new,
        "delta_good": good_new - calc["good"],
    }
