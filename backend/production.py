"""Parse a participant batch, preserve its evidence, and calculate shift facts."""

import csv
import io
from collections import Counter
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from fractions import Fraction
from itertools import groupby

FIELDS = {
    "shifts": "product start end planned_seconds ideal_cycle_s active_cavities target_good",
    "states": "record_id start end state",
    "cycles": "cycle_no end duration_s produced",
    "messages": "record_id time message",
    "notes": "record_id start end comment",
    "quality": "scope produced rejected",
    "planned_breaks": "start end",
}
NUMBERS = {
        "planned_seconds",
        "active_cavities",
        "target_good",
        "cycle_no",
        "produced",
        "rejected",
    }


def instant(value):
    dt = datetime.fromisoformat(value)
    if not dt.tzinfo:
        raise ValueError("Укажите часовой пояс")
    return dt


def exact_duration(row):
    delta = instant(row["end"]) - instant(row["start"])
    return Fraction(delta // timedelta(microseconds=1), 1_000_000)


def duration(row):
    return float(exact_duration(row))


def check(ok, message):
    if not ok:
        raise ValueError(message)


def parse(files, machines):
    check(
        set(files) == {f"{name}.csv" for name in FIELDS}, "Нужны семь CSV одного набора"
    )
    shifts = {}
    for name, columns in FIELDS.items():
        filename = name + ".csv"
        reader = csv.DictReader(
            io.StringIO(files[filename].decode("utf-8-sig")), strict=True
        )
        fields = ["machine_id", "shift_id", *columns.split()]
        check(
            reader.fieldnames is not None
            and sorted(reader.fieldnames) == sorted(fields),
            f"{filename}: неверный заголовок",
        )
        seen = set()
        for row in reader:
            try:
                check(
                    set(row) == set(fields) and all(row.values()),
                    "Пустое или лишнее поле",
                )
                machine, shift = row["machine_id"], row["shift_id"]
                check(machine in machines, "Станок вне области импорта")
                key = machine, shift
                for field, value in row.items():
                    if field in NUMBERS:
                        row[field] = int(value)
                        check(row[field] >= 0, f"{field}: отрицательное число")
                    if field in ("ideal_cycle_s", "duration_s"):
                        number = Decimal(value)
                        check(
                            number.is_finite() and number > 0,
                            f"{field}: нужно положительное число",
                        )
                        # Keep the supplied decimal until ratio calculation. Cycle timestamps
                        # have microsecond resolution, so reject finer durations at import.
                        if field == "duration_s":
                            check(
                                number * 1_000_000 == int(number * 1_000_000),
                                "duration_s: точность до микросекунд",
                            )
                            row[field] = float(number)
                    if field in ("time", "start", "end"):
                        instant(value)
                unique = (
                    key,
                    row.get(
                        "record_id",
                        row.get(
                            "cycle_no",
                            row.get("start") if name == "planned_breaks" else None,
                        ),
                    ),
                )
                check(unique not in seen, "Повтор ключа")
                seen.add(unique)
                if "start" in row and "end" in row:
                    check(duration(row) > 0, "Некорректный интервал")
                if name == "shifts":
                    check(row["active_cavities"] > 0, "Нулевое число гнёзд")
                    shifts[key] = {f: [] for f in FIELDS}
                check(key in shifts, "Смена отсутствует в shifts.csv")
                shifts[key][name].append(row)
            except (ValueError, OverflowError, InvalidOperation) as exc:
                raise ValueError(
                    f"{filename}, строка {reader.line_num}: {exc}"
                ) from exc
    check(bool(shifts), "В наборе нет смен")
    for group in shifts.values():
        validate(group)
    return list(shifts.values())


def validate(group):
    shift = group["shifts"][0]
    states = sorted(group["states"], key=lambda r: instant(r["start"]))
    cursor = instant(shift["start"])
    for row in states:
        check(
            row["state"] in ("RUN", "STOP", "BREAK", "NO_SIGNAL"),
            "states.csv: неизвестное состояние",
        )
        check(
            instant(row["start"]) == cursor,
            "states.csv: разрыв или пересечение состояний",
        )
        cursor = instant(row["end"])
    check(cursor == instant(shift["end"]), "states.csv: состояния не покрывают смену")
    group["states"] = states
    breaks = lambda rows: sorted((instant(r["start"]), instant(r["end"])) for r in rows)
    check(
        breaks(group["planned_breaks"])
        == breaks(r for r in states if r["state"] == "BREAK"),
        "planned_breaks.csv: перерывы расходятся",
    )
    check(
        sum(exact_duration(r) for r in states if r["state"] != "BREAK")
        == shift["planned_seconds"],
        "shifts.csv: плановое время расходится",
    )
    check(len(group["quality"]) == 1, "quality.csv: нужна одна сводка на смену")
    quality = group["quality"][0]
    check(
        quality["scope"] in ("whole_shift", "observed_cycles_only"),
        "quality.csv: неверная область",
    )
    check(
        quality["rejected"]
        <= quality["produced"]
        == sum(r["produced"] for r in group["cycles"]),
        "quality.csv: выпуск и брак расходятся с циклами",
    )
    group["cycles"].sort(key=lambda r: instant(r["end"]))
    last = instant(shift["start"])
    for cycle in group["cycles"]:
        end = instant(cycle["end"])
        start = end - timedelta(seconds=cycle["duration_s"])
        check(
            last <= start
            and any(
                instant(s["start"]) <= start and end <= instant(s["end"])
                for s in states
                if s["state"] == "RUN"
            ),
            "cycles.csv: цикл вне рабочего интервала",
        )
        last = end
    for row in group["notes"] + group["messages"]:
        start = instant(row.get("time") or row["start"])
        end = instant(row.get("time") or row["end"])
        check(
            instant(shift["start"]) <= start < instant(shift["end"])
            and end <= instant(shift["end"]),
            "Свидетельство вне смены",
        )


def evidence(group, stop):
    start, end = instant(stop["start"]), instant(stop["end"])
    messages = [r for r in group["messages"] if start <= instant(r["time"]) < end]
    notes = [
        r
        for r in group["notes"]
        if instant(r["start"]) < end and instant(r["end"]) > start
    ]
    return messages + notes


def facts(group):
    shift, quality = group["shifts"][0], group["quality"][0]
    # Accumulate exact interval lengths. Convert ratios only at the JSON boundary.
    times = Counter()
    for state in group["states"]:
        times[state["state"]] += exact_duration(state)
    good = quality["produced"] - quality["rejected"]
    ideal = Fraction(str(shift["ideal_cycle_s"])) / shift["active_cavities"]
    plan, run, produced = shift["planned_seconds"], times["RUN"], quality["produced"]
    full = times["NO_SIGNAL"] == 0 and quality["scope"] == "whole_shift"
    target = shift["target_good"]

    def ratio(numerator, denominator):
        return float(Fraction(numerator) / denominator) if denominator else None

    counterfactual = None
    if full and produced and plan:
        # Each continuous RUN interval can only finish a whole mould cycle.
        cycle = Fraction(str(shift["ideal_cycle_s"]))
        cycles = sum(
            sum(exact_duration(r) for r in interval) // cycle
            for state, interval in groupby(group["states"], key=lambda r: r["state"])
            if state == "RUN"
        )
        units = cycles * shift["active_cavities"]
        expected_good = Fraction(units * good, produced)
        counterfactual = {
            "produced": units,
            "expected_good": float(expected_good),
            "expected_rejected": float(units - expected_good),
            "gain": float(expected_good - good),
            "oee": ratio(expected_good * ideal, plan),
        }

    return {
        "counterfactual": counterfactual,
        "good": good,
        "produced": produced,
        "rejected": quality["rejected"],
        "complete": full,
        "shortage": max(0, target - good) if full else None,
        "fulfillment": ratio(good, target) if full else None,
        "availability": ratio(run, plan) if full else None,
        "performance": ratio(produced * ideal, run) if full else None,
        "quality": ratio(good, produced) if full else None,
        "oee": ratio(good * ideal, plan) if full else None,
        "coverage": ratio(plan - times["NO_SIGNAL"], plan),
        "run": float(run),
        "stop": float(times["STOP"]),
        "unknown": float(times["NO_SIGNAL"]),
        "ideal_seconds_per_piece": float(ideal),
        "maximum": float(plan / ideal),
        "stop_loss": float(times["STOP"] / ideal) if full else None,
        "speed_loss": float(run / ideal - produced) if full else None,
    }
