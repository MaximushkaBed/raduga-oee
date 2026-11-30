"""Демо-участок: один день (6 ноября 2026) на пяти станках для наглядной схемы участка.

Учебный набор training-01 — данные кейса с контрольными числами (S01: OEE 76%, S10 без связи), его не
трогаем. Схеме участка на экране 16 нужен день, где станков больше двух и исходы разные, поэтому здесь
отдельный источник demo-floor со своими CSV. Данные генерируются детерминированно (без случайности:
повторный запуск даёт те же строки, и импорт распознаёт их как дубликаты) и идут через обычный
preview → commit с теми же проверками, что и CSV участника. Показатели считает сервер — здесь только
исходные записи: состояния, циклы, сообщения станка, записи мастера, перерыв и сводка ОТК.

Исходы дня задуманы так, чтобы на схеме были все цвета, кроме «смена идёт» (CSV описывает закрытые смены):
TPA-01 и TPA-04 не выполнили задание (остановки и замедление цикла), TPA-02 и TPA-03 выполнили,
у TPA-05 час без связи — итог неизвестен.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

TZ = timezone(timedelta(hours=5))
DAY = datetime(2026, 11, 6, tzinfo=TZ)
SHIFT_START = DAY.replace(hour=8)
SHIFT_END = DAY.replace(hour=16)
BREAK = (DAY.replace(hour=11, minute=50), DAY.replace(hour=12, minute=20))
PLANNED_SECONDS = int((SHIFT_END - SHIFT_START - (BREAK[1] - BREAK[0])).total_seconds())

SOURCE_SLUG = "demo-floor"
SOURCE_TITLE = "Демо-участок · 5 станков"
# Свой вид источника: витрина для показа, а не рабочий импорт. Источник по умолчанию в интерфейсе —
# первый в /capabilities; с видом import демо-участок встал бы по алфавиту раньше training-01, и экраны
# открывались бы на одном дне 6 ноября. Вид demo занят копиями учебных туров (их удаляет очистка).
SOURCE_KIND = "showcase"
MACHINES = ("TPA-01", "TPA-02", "TPA-03", "TPA-04", "TPA-05")
# обычный цикл живого станка чуть дольше норматива; ровно 100% производительности выглядело бы выдумкой
BASE_SLOWDOWN = 1.03


def at(hhmm: str) -> datetime:
    """Время дня 6 ноября: «09:40» → datetime с поясом +05:00."""
    h, m = map(int, hhmm.split(":"))
    return DAY.replace(hour=h, minute=m)


@dataclass(frozen=True)
class Stop:
    """Остановка с сообщением станка и записью мастера (свидетельства для разбора причины)."""

    start: str
    end: str
    message: str
    note: str


@dataclass(frozen=True)
class MachineDay:
    """Смена станка: изделие, норматив, события дня и задуманный исход (через задание к выпуску)."""

    machine: str
    shift: str
    product: str
    ideal_cycle_s: int
    cavities: int
    stops: tuple[Stop, ...] = ()
    slow: tuple[tuple[str, str, float], ...] = ()  # окна замедления: начало, конец, множитель цикла
    no_signal: tuple[str, str] | None = None  # интервал без связи — итог смены неизвестен
    reject_rate: float = 0.03
    # задание = годные × коэффициент: > 1 — недовыпуск, < 1 — задание выполнено
    target_factor: float = 1.0


PLAN: tuple[MachineDay, ...] = (
    MachineDay(
        "TPA-01",
        "S11",
        "Корпус",
        30,
        2,
        stops=(
            Stop("09:20", "09:55", "Зафиксировано падение давления в контуре", "Меняли уплотнение гидроцилиндра."),
            Stop("14:10", "14:30", "Нижний уровень в бункере", "Ждали гранулу со склада сырья."),
        ),
        slow=(("12:40", "13:40", 1.25),),
        target_factor=1.07,
    ),
    MachineDay(
        "TPA-02",
        "S12",
        "Крышка",
        24,
        4,
        stops=(Stop("10:30", "10:40", "Сработал датчик закрытия двери", "Оператор поправил защитное ограждение."),),
        target_factor=0.97,
    ),
    MachineDay("TPA-03", "S13", "Колпачок", 18, 8, reject_rate=0.02, target_factor=0.98),
    MachineDay(
        "TPA-04",
        "S14",
        "Ручка",
        40,
        2,
        stops=(
            Stop("08:40", "09:30", "Переход на другую пресс-форму", "Переналадка на новую ручку."),
            Stop(
                "13:00", "13:25", "Перегрев зоны 3 материального цилиндра", "Чистили термопару, проверили нагреватель."
            ),
        ),
        slow=(("14:00", "15:30", 1.15),),
        reject_rate=0.05,
        target_factor=1.12,
    ),
    MachineDay(
        "TPA-05",
        "S15",
        "Заглушка",
        20,
        4,
        stops=(Stop("10:00", "10:15", "Аварийная остановка оператором", "Сняли застрявшую деталь из формы."),),
        no_signal=("13:00", "14:00"),
        target_factor=1.0,
    ),
)


def _timeline(day: MachineDay) -> list[tuple[datetime, datetime, str]]:
    """Сплошная лента состояний смены: RUN, STOP, NO_SIGNAL и перерыв BREAK без пропусков."""
    marks = [(at(s.start), at(s.end), "STOP") for s in day.stops]
    if day.no_signal:
        marks.append((at(day.no_signal[0]), at(day.no_signal[1]), "NO_SIGNAL"))
    marks.append((BREAK[0], BREAK[1], "BREAK"))
    marks.sort()
    out, t = [], SHIFT_START
    for start, end, state in marks:
        if start > t:
            out.append((t, start, "RUN"))
        out.append((start, end, state))
        t = end
    if t < SHIFT_END:
        out.append((t, SHIFT_END, "RUN"))
    return out


def _cycle_seconds(day: MachineDay, t: datetime) -> float:
    """Цикл чуть медленнее норматива (как у живого станка), в окнах замедления — заметно медленнее.

    Базовые +3% ниже порога медленного цикла (10%, metrics.SLOW_THRESHOLD): эпизодами замедления
    становятся только задуманные окна. Округление до 0,1 с — как в данных станка.
    """
    factor = BASE_SLOWDOWN
    for start, end, slow in day.slow:
        if at(start) <= t < at(end):
            factor = slow
    return round(day.ideal_cycle_s * factor, 1)


def _cycles(day: MachineDay, timeline: list[tuple[datetime, datetime, str]]) -> list[tuple[int, datetime, float]]:
    """Циклы только внутри RUN: цикл завершается не позже конца интервала работы."""
    out: list[tuple[int, datetime, float]] = []
    for start, end, state in timeline:
        if state != "RUN":
            continue
        t = start
        while True:
            d = _cycle_seconds(day, t)
            if t + timedelta(seconds=d) > end:
                break
            t += timedelta(seconds=d)
            out.append((len(out) + 1, t, d))
    return out


def _iso(t: datetime) -> str:
    return t.isoformat()


def _csv(header: list[str], rows: list[list]) -> bytes:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(header)
    w.writerows(rows)
    return buf.getvalue().encode("utf-8")


def floor_files() -> list[tuple[str, bytes]]:
    """Семь CSV демо-дня в формате участника (spec/data/participant): имя файла и содержимое."""
    shifts, states, cycles, messages, notes, breaks, quality = [], [], [], [], [], [], []
    for day in PLAN:
        m, s = day.machine, day.shift
        timeline = _timeline(day)
        for i, (start, end, state) in enumerate(timeline):
            states.append([m, s, f"{s}-T{i}", _iso(start), _iso(end), state])
        day_cycles = _cycles(day, timeline)
        for no, end, d in day_cycles:
            cycles.append([m, s, no, _iso(end), f"{d:g}", day.cavities])
        for i, stop in enumerate(day.stops):
            messages.append([m, s, f"{s}-A{i}", _iso(at(stop.start) + timedelta(seconds=7)), stop.message])
            notes.append(
                [m, s, f"{s}-N{i}", _iso(at(stop.start) + timedelta(minutes=1)), _iso(at(stop.end)), stop.note]
            )
        breaks.append([m, s, _iso(BREAK[0]), _iso(BREAK[1])])
        produced = len(day_cycles) * day.cavities
        rejected = round(produced * day.reject_rate)
        good = produced - rejected
        # без связи часть выпуска не наблюдалась: сводка ОТК только по наблюдённым циклам
        scope = "observed_cycles_only" if day.no_signal else "whole_shift"
        quality.append([m, s, scope, produced, rejected])
        target = int(round(good * day.target_factor, -1))
        shifts.append(
            [
                m,
                s,
                day.product,
                _iso(SHIFT_START),
                _iso(SHIFT_END),
                PLANNED_SECONDS,
                day.ideal_cycle_s,
                day.cavities,
                target,
            ]
        )
    return [
        (
            "shifts.csv",
            _csv(
                [
                    "machine_id",
                    "shift_id",
                    "product",
                    "start",
                    "end",
                    "planned_seconds",
                    "ideal_cycle_s",
                    "active_cavities",
                    "target_good",
                ],
                shifts,
            ),
        ),
        ("states.csv", _csv(["machine_id", "shift_id", "record_id", "start", "end", "state"], states)),
        ("cycles.csv", _csv(["machine_id", "shift_id", "cycle_no", "end", "duration_s", "produced"], cycles)),
        ("messages.csv", _csv(["machine_id", "shift_id", "record_id", "time", "message"], messages)),
        ("notes.csv", _csv(["machine_id", "shift_id", "record_id", "start", "end", "comment"], notes)),
        ("planned_breaks.csv", _csv(["machine_id", "shift_id", "start", "end"], breaks)),
        ("quality.csv", _csv(["machine_id", "shift_id", "scope", "produced", "rejected"], quality)),
    ]
