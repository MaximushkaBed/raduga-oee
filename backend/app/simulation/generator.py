"""Детерминированный генератор синтетического многодневного сценария по ScenarioSpecV1 и seed.

Строки выдаются в формате участнических CSV (shifts, states, cycles, messages, notes, quality,
planned_breaks) и дальше идут тем же путём публикации и приёма, что и воспроизведение S01
(emulator.publish_rows → streaming.ingest_events). Случайность привязана к логическим событиям —
(seed, версия генератора, номер дня), — поэтому скорость и шаг виртуальных часов не меняют итог
(см. specs/backend/modules/experiments.md).

Модуль не пишет в БД, не проверяет условия (это scenarios.validate) и не обращается к ИИ.
Параметры генератора не используются как признаки прогноза: прогноз видит только наблюдения.
Любое изменение порядка вызовов rng меняет события — для этого поднимается GENERATOR_VERSION.
"""

from __future__ import annotations

import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

GENERATOR_VERSION = "gen-v3"
MIXED_VERSION = "gen-v2"
LEGACY_VERSION = "gen-v1"
STOP_PROFILES = ("mixed", "none", "changeover", "short_failures")
# Полный план находится в памяти и у API, и у исполнителя. Это бюджет одного прогона стенда;
# число гнёзд влияет на количество изделий за цикл, но не добавляет строк в план.
MAX_RUN_CYCLES = 300_000
MIN_CYCLE_SHARE = 0.95
TZ = timezone(timedelta(hours=5))  # Asia/Almaty, UTC+05:00 без перехода на летнее время

# Допущения синтетики (проектные, не нормы завода). Интервалы — в минутах от начала смены.
EDGE_MARGIN_MINUTES = 20  # остановки и пропуски связи не ставятся у самых краёв смены
MIN_GAP_MINUTES = 10  # минимальный зазор между перерывом, остановками и пропуском связи
PLACE_ATTEMPTS = 60  # попыток разместить интервал; не вышло — интервал просто не создаётся
RAW_DELAY_PROBABILITY = 0.35  # доля дней с задержкой сырья, если эффект включён
SIGNAL_GAP_PROBABILITY = 0.15  # доля дней с пропуском связи, если эффект включён
NOTE_PROBABILITY = 0.85  # мастер записывает причину не всегда
MESSAGE_DELAY_S = 7  # сообщение контроллера приходит через несколько секунд после остановки

# Сообщение станка и записка мастера для каждой причины — формулировки из реального набора данных.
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
    """Плановая смена дня: номер дня, идентификатор (D01, D02, …) и окно смены."""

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
    """Время в формате участнических CSV: +05:00, миллисекунды — только если они есть."""
    dt = dt.astimezone(TZ)
    return dt.isoformat(timespec="milliseconds") if dt.microsecond else dt.isoformat(timespec="seconds")


def check_cycle_budget(days: int, planned_seconds: int, ideal_cycle_s: float) -> None:
    """Проверить верхнюю границу числа циклов до выделения памяти для событий."""
    shortest = round(ideal_cycle_s * MIN_CYCLE_SHARE, 1)
    if shortest <= 0:
        raise ValueError("Норматив слишком мал для точности генератора 0,1 с.")
    if days * planned_seconds > MAX_RUN_CYCLES * shortest:
        raise ValueError(f"Расчётное число циклов превышает лимит {MAX_RUN_CYCLES} на прогон.")


def _place(
    rng: random.Random, busy: list[tuple[float, float]], length: float, lo: float, hi: float, version: str
) -> tuple[float, float] | None:
    """Случайно размещает интервал длины length (мин) в [lo, hi] с зазором до занятых; None — не нашлось места."""
    if version != LEGACY_VERSION and length > hi - lo:
        return None
    for _ in range(PLACE_ATTEMPTS):
        start = rng.uniform(lo, hi - length)
        end = start + length
        if all(end + MIN_GAP_MINUTES <= b0 or start >= b1 + MIN_GAP_MINUTES for b0, b1 in busy):
            return (start, end)
    return None


def version_for(spec: dict) -> str:
    """Старые условия и явный смешанный профиль сохраняют последовательность событий gen-v2."""
    return MIXED_VERSION if spec["effects"].get("stop_profile", "mixed") == "mixed" else GENERATOR_VERSION


def _background_stops(rng: random.Random, profile: str) -> list[tuple[str, int, int]]:
    """Причины и диапазоны длительности в минутах. Ожидание сырья включается отдельно."""
    if profile == "none":
        return []
    if profile == "changeover":
        return [("changeover", 30, 60)]
    if profile == "short_failures":
        return [("failure", 3, 8)] * rng.randint(2, 4)
    if profile != "mixed":
        raise ValueError("Неизвестный профиль фоновых остановок.")
    # Сначала выбираем все причины, а длительности — уже при размещении. Так были построены старые прогоны.
    return [
        (rng.choices(["failure", "changeover", "other"], weights=[35, 35, 30])[0], 10, 30)
        for _ in range(rng.choice([1, 1, 2]))
    ]


def day_rows(
    spec: dict, seed: int, plan: DayPlan, machine_id: str, product: str, *, version: str | None = None
) -> dict[str, list[dict]]:
    """Строки CSV одного дня сценария; один и тот же (seed, plan.index) всегда даёт одни и те же строки.

    Состав дня: смена, перерыв, фоновые остановки выбранного профиля, возможные задержка сырья и пропуск связи — тогда
    сводка ОТК только по наблюдаемой части, — постепенный рост цикла к концу сценария и 0–2 эпизода
    замедления. Выпуск в сводке равен сумме циклов; брак — доля reject_rate с шумом.
    """
    if version is None:
        version = version_for(spec)
    rng = random.Random(f"{seed}:{version}:{plan.index}")
    sch, base, eff = spec["schedule"], spec["baseline"], spec["effects"]
    dur_min = sch["duration_minutes"]
    ideal, cavities = float(base["ideal_cycle_s"]), int(base["active_cavities"])
    days = spec["duration_days"]
    # Скрытая деградация: множитель цикла растёт линейно от 1 в первый день до cycle_multiplier_end в последний.
    drift = 1.0 + (eff["cycle_multiplier_end"] - 1.0) * (plan.index / (days - 1) if days > 1 else 1.0)
    sid = plan.shift_id
    rows: dict[str, list[dict]] = {
        k: [] for k in ("shifts", "states", "cycles", "messages", "notes", "quality", "planned_breaks")
    }

    # Как в участнических данных: плановое время уже без перерыва.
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
            "active_cavities": str(cavities),
            "target_good": str(base["target_good"]),
        }
    )

    # Интервалы в минутах от начала смены: перерыв, остановки, пропуск связи.
    busy: list[tuple[float, float]] = []
    intervals: list[tuple[float, float, str, str | None]] = []
    if sch["break_minutes"] > 0:
        brk = (float(sch["break_offset_minutes"]), float(sch["break_offset_minutes"] + sch["break_minutes"]))
        busy.append(brk)
        intervals.append((*brk, "BREAK", None))
        rows["planned_breaks"].append(
            {
                "machine_id": machine_id,
                "shift_id": sid,
                "start": _iso(plan.start + timedelta(minutes=brk[0])),
                "end": _iso(plan.start + timedelta(minutes=brk[1])),
            }
        )
    profile = eff.get("stop_profile", "mixed") if version == GENERATOR_VERSION else "mixed"
    stops = _background_stops(rng, profile)
    if eff["raw_material_delays"] and rng.random() < RAW_DELAY_PROBABILITY:
        stops.append(("material_wait", 15, 40))
    for cause, min_minutes, max_minutes in stops:
        length = float(rng.randint(min_minutes, max_minutes))
        place = _place(rng, busy, length, EDGE_MARGIN_MINUTES, dur_min - EDGE_MARGIN_MINUTES, version)
        if place:
            busy.append(place)
            intervals.append((*place, "STOP", cause))
    gap = eff["signal_gaps"] and rng.random() < SIGNAL_GAP_PROBABILITY
    if gap:
        place = _place(
            rng, busy, float(rng.randint(20, 90)), EDGE_MARGIN_MINUTES, dur_min - EDGE_MARGIN_MINUTES, version
        )
        if place:
            busy.append(place)
            intervals.append((*place, "NO_SIGNAL", None))
        else:
            gap = False  # пропуск не поместился — смена полная, сводка ОТК по всей смене
    intervals.sort()

    # Лента состояний: RUN заполняет промежутки; эпизоды замедления задаются по номерам циклов.
    expected_cycles = int(dur_min * 60 / (ideal * drift))
    episodes = []
    for _ in range(rng.choice([0, 1, 1, 2])):
        length = rng.randint(25, 60)
        start_cycle = rng.randint(10, max(11, expected_cycles - length - 10))
        episodes.append((start_cycle, start_cycle + length, rng.uniform(1.15, 1.35)))

    def cycle_duration(n: int) -> float:
        """Длительность цикла n, с: тренд × шум ±1% × множитель эпизода; не короче 95% идеального."""
        factor = drift * (1 + rng.gauss(0, 0.01))
        for ep_from, ep_to, ep_factor in episodes:
            if ep_from <= n < ep_to:
                factor *= ep_factor
        return round(max(ideal * MIN_CYCLE_SHARE, ideal * factor), 1)

    segments: list[tuple[float, float, str, str | None]] = []
    cursor_min = 0.0
    for seg_from, seg_to, kind, cause in intervals:
        if seg_from > cursor_min:
            segments.append((cursor_min, seg_from, "RUN", None))
        segments.append((seg_from, seg_to, kind, cause))
        cursor_min = seg_to
    if cursor_min < dur_min:
        segments.append((cursor_min, float(dur_min), "RUN", None))

    cycle_no = 0
    produced = 0
    counters = {"R": 0, "D": 0, "A": 0, "N": 0}  # номера записей: RUN, остановка, сообщение, записка
    for seg_from, seg_to, kind, cause in segments:
        seg_start, seg_end = plan.start + timedelta(minutes=seg_from), plan.start + timedelta(minutes=seg_to)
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
            cycle_start = seg_start
            while True:
                # Цикл, который не успевает закончиться до конца RUN, не записывается: незавершённый цикл
                # не даёт изделий. Его случайная длительность уже взята из rng — это часть воспроизводимой последовательности.
                duration_s = cycle_duration(cycle_no)
                if duration_s > (seg_end - cycle_start).total_seconds():
                    break
                cycle_end = cycle_start + timedelta(seconds=duration_s)
                cycle_no += 1
                produced += cavities
                rows["cycles"].append(
                    {
                        "machine_id": machine_id,
                        "shift_id": sid,
                        "cycle_no": str(cycle_no),
                        "end": _iso(cycle_end),
                        "duration_s": f"{duration_s:g}",
                        "produced": str(cavities),
                    }
                )
                cycle_start = cycle_end
        elif kind == "STOP":
            msg, note = rng.choice(CAUSE_TEXTS[cause])
            msg_no = counters["A"]
            counters["A"] += 1
            rows["messages"].append(
                {
                    "machine_id": machine_id,
                    "shift_id": sid,
                    "record_id": f"{sid}-A{msg_no}",
                    "time": _iso(seg_start + timedelta(seconds=MESSAGE_DELAY_S)),
                    "message": msg,
                }
            )
            if rng.random() < NOTE_PROBABILITY:
                note_no = counters["N"]
                counters["N"] += 1
                rows["notes"].append(
                    {
                        "machine_id": machine_id,
                        "shift_id": sid,
                        "record_id": f"{sid}-N{note_no}",
                        "start": _iso(seg_start + timedelta(minutes=1)),
                        "end": _iso(seg_end),
                        "comment": note,
                    }
                )

    # Брак — доля reject_rate с дневным шумом в пределах ×0,3…×2 и не больше выпуска.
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
