"""Детерминированный генератор синтетического многодневного сценария по ScenarioSpecV1 и seed.

Строки выдаются в формате участнических CSV (shifts, states, cycles, messages, notes, quality,
planned_breaks) и дальше идут тем же путём публикации и приёма, что и воспроизведение S01.
Случайность привязана к логическим событиям — (seed, версия движка, номер дня), — поэтому скорость
и шаг виртуальных часов не меняют итог. Параметры генератора не используются как признаки прогноза.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

GENERATOR_VERSION = "gen-v1"
TZ = timezone(timedelta(hours=5))  # Asia/Almaty, UTC+05:00 без перехода на летнее время

CAUSE_TEXTS = {
    "failure": [
        ("Зафиксировано падение давления в контуре", "Устранили течь, после проверки запустились."),
        ("Сработала защита гидронасоса", "Заменили датчик давления, запустились."),
    ],
    "changeover": [("Выбран режим настройки", "Поставили другую форму, проверили первый отлив.")],
    "material_wait": [("Нижний уровень в бункере", "Гранулу подвезли только к концу остановки.")],
    "other": [
        ("Цикл остановлен с панели", "Пересчитывали тару по просьбе ОТК."),
        ("Автоматический цикл прерван", "Вернулись к работе. Подробностей в журнале нет."),
    ],
}


@dataclass
class DayPlan:
    index: int  # 0..duration-1
    shift_id: str
    start: datetime
    end: datetime


def schedule(spec: dict, start_date: str) -> list[DayPlan]:
    """Расписание смен известно заранее (план), будущие исходы — нет."""
    d0 = date.fromisoformat(start_date)
    hh, mm = map(int, spec["schedule"]["start_local"].split(":"))
    out = []
    for i in range(spec["duration_days"]):
        day = d0 + timedelta(days=i)
        start = datetime(day.year, day.month, day.day, hh, mm, tzinfo=TZ)
        out.append(DayPlan(i, f"D{i + 1:02d}", start, start + timedelta(minutes=spec["schedule"]["duration_minutes"])))
    return out


def _iso(dt: datetime) -> str:
    dt = dt.astimezone(TZ)
    return dt.isoformat(timespec="milliseconds") if dt.microsecond else dt.isoformat(timespec="seconds")


def _place(
    rng: random.Random, busy: list[tuple[float, float]], length: float, lo: float, hi: float
) -> tuple[float, float] | None:
    for _ in range(60):
        s = rng.uniform(lo, hi - length)
        e = s + length
        if all(e + 10 <= b0 or s >= b1 + 10 for b0, b1 in busy):
            return (s, e)
    return None


def day_rows(spec: dict, seed: int, plan: DayPlan, machine_id: str, product: str) -> dict[str, list[dict]]:
    rng = random.Random(f"{seed}:{GENERATOR_VERSION}:{plan.index}")
    sch, base, eff = spec["schedule"], spec["baseline"], spec["effects"]
    dur_min = sch["duration_minutes"]
    ideal, cav = float(base["ideal_cycle_s"]), int(base["active_cavities"])
    days = spec["duration_days"]
    mult = 1.0 + (eff["cycle_multiplier_end"] - 1.0) * (plan.index / (days - 1) if days > 1 else 1.0)
    sid = plan.shift_id
    rows: dict[str, list[dict]] = {
        k: [] for k in ("shifts", "states", "cycles", "messages", "notes", "quality", "planned_breaks")
    }

    planned_seconds = (dur_min - sch["break_minutes"]) * 60
    rows["shifts"].append(
        {
            "machine_id": machine_id,
            "shift_id": sid,
            "product": product,
            "start": _iso(plan.start),
            "end": _iso(plan.end),
            "planned_seconds": str(planned_seconds),
            "ideal_cycle_s": f"{ideal:g}",
            "active_cavities": str(cav),
            "target_good": str(base["target_good"]),
        }
    )

    # интервалы в минутах от начала смены: перерыв, остановки, пропуск связи
    busy: list[tuple[float, float]] = []
    intervals: list[tuple[float, float, str, str | None]] = []
    if sch["break_minutes"] > 0:
        b = (float(sch["break_offset_minutes"]), float(sch["break_offset_minutes"] + sch["break_minutes"]))
        busy.append(b)
        intervals.append((*b, "BREAK", None))
        rows["planned_breaks"].append(
            {
                "machine_id": machine_id,
                "shift_id": sid,
                "start": _iso(plan.start + timedelta(minutes=b[0])),
                "end": _iso(plan.start + timedelta(minutes=b[1])),
            }
        )
    causes = []
    for _ in range(rng.choice([1, 1, 2])):
        causes.append(rng.choices(["failure", "changeover", "other"], weights=[35, 35, 30])[0])
    if eff["raw_material_delays"] and rng.random() < 0.35:
        causes.append("material_wait")
    for cause in causes:
        length = float(rng.randint(15, 40) if cause == "material_wait" else rng.randint(10, 30))
        place = _place(rng, busy, length, 20, dur_min - 20)
        if place:
            busy.append(place)
            intervals.append((*place, "STOP", cause))
    gap = eff["signal_gaps"] and rng.random() < 0.15
    if gap:
        place = _place(rng, busy, float(rng.randint(20, 90)), 20, dur_min - 20)
        if place:
            busy.append(place)
            intervals.append((*place, "NO_SIGNAL", None))
        else:
            gap = False
    intervals.sort()

    # ленту состояний RUN заполняет промежутки; эпизоды замедления — по номерам циклов
    expected_cycles = int(dur_min * 60 / (ideal * mult))
    episodes = []
    for _ in range(rng.choice([0, 1, 1, 2])):
        length = rng.randint(25, 60)
        start_c = rng.randint(10, max(11, expected_cycles - length - 10))
        episodes.append((start_c, start_c + length, rng.uniform(1.15, 1.35)))

    def cycle_duration(n: int) -> float:
        f = mult * (1 + rng.gauss(0, 0.01))
        for a, b, k in episodes:
            if a <= n < b:
                f *= k
        return round(max(ideal * 0.95, ideal * f), 1)

    segments: list[tuple[float, float, str, str | None]] = []
    t = 0.0
    for s, e, kind, cause in intervals:
        if s > t:
            segments.append((t, s, "RUN", None))
        segments.append((s, e, kind, cause))
        t = e
    if t < dur_min:
        segments.append((t, float(dur_min), "RUN", None))

    cycle_no = 0
    produced = 0
    counters = {"R": 0, "D": 0, "A": 0, "N": 0}
    for s, e, kind, cause in segments:
        seg_start, seg_end = plan.start + timedelta(minutes=s), plan.start + timedelta(minutes=e)
        if kind == "RUN":
            rid = f"{sid}-R{counters['R']}"
            counters["R"] += 1
        elif kind == "STOP":
            rid = f"{sid}-D{counters['D']}"
            counters["D"] += 1
        elif kind == "BREAK":
            rid = f"{sid}-B"
        else:
            rid = f"{sid}-G"
        rows["states"].append(
            {
                "machine_id": machine_id,
                "shift_id": sid,
                "record_id": rid,
                "start": _iso(seg_start),
                "end": _iso(seg_end),
                "state": kind,
            }
        )
        if kind == "RUN":
            cur = seg_start
            while True:
                d = cycle_duration(cycle_no)
                nxt = cur + timedelta(seconds=d)
                if nxt > seg_end:
                    break
                cycle_no += 1
                produced += cav
                rows["cycles"].append(
                    {
                        "machine_id": machine_id,
                        "shift_id": sid,
                        "cycle_no": str(cycle_no),
                        "end": _iso(nxt),
                        "duration_s": f"{d:g}",
                        "produced": str(cav),
                    }
                )
                cur = nxt
        elif kind == "STOP":
            msg, note = rng.choice(CAUSE_TEXTS[cause])
            a = counters["A"]
            counters["A"] += 1
            rows["messages"].append(
                {
                    "machine_id": machine_id,
                    "shift_id": sid,
                    "record_id": f"{sid}-A{a}",
                    "time": _iso(seg_start + timedelta(seconds=7)),
                    "message": msg,
                }
            )
            if rng.random() < 0.85:  # мастер записывает не всегда
                n = counters["N"]
                counters["N"] += 1
                rows["notes"].append(
                    {
                        "machine_id": machine_id,
                        "shift_id": sid,
                        "record_id": f"{sid}-N{n}",
                        "start": _iso(seg_start + timedelta(minutes=1)),
                        "end": _iso(seg_end),
                        "comment": note,
                    }
                )

    noise = min(2.0, max(0.3, 1 + rng.gauss(0, 0.2)))
    rejected = min(produced, int(round(produced * eff["reject_rate"] * noise)))
    rows["quality"].append(
        {
            "machine_id": machine_id,
            "shift_id": sid,
            "scope": "observed_cycles_only" if gap else "whole_shift",
            "produced": str(produced),
            "rejected": str(rejected),
        }
    )
    return rows
