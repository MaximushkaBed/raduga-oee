"""Эмулятор ТПА и движок виртуальных часов: воспроизведение смены-шаблона (S01) и сценарных прогонов.

События поступают в систему в порядке возникновения через тот же приём, что и внешний поток
(streaming.ingest_events), в отдельный источник прогона — эмулятор не пишет в таблицы напрямую, иначе
он ничего бы не доказывал (specs/backend/modules/production.md).
Модель публикации (spec/docs/architecture.md, «Три времени и отсутствие утечки будущего»): задание
и график перерывов известны с начала смены; состояние — в момент входа в него (конец неизвестен
до выхода); цикл — в момент завершения; сообщение — в свой момент; запись мастера — в конце своего
интервала; сводка качества — в конце смены.

Виртуальные часы никогда не опережают принятые события: продвижение часов и приём пачки событий
выполняются в одной транзакции, поэтому будущего просто нет в БД. Скорость и частота тиков не меняют
итог (specs/backend/modules/experiments.md). Показатели модуль не считает,
содержимое сценарных смен строит generator.py, прогноз — forecasting.py: при закрытии смены эмулятор
передаёт ему явную отсечку и план следующей смены из опубликованного расписания.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi import HTTPException
from psycopg.errors import LockNotAvailable
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.db.crud import accounts as accounts_crud
from app.db.crud import shifts as shifts_crud
from app.db.crud import simulation as simulation_crud
from app.db.crud import sources as sources_crud
from app.db.crud.simulation import lock_run as lock_run
from app.db.models.accounts import Organization
from app.db.models.shifts import Shift
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.types import utcnow
from app.forecasts import forecasting
from app.forecasts.baseline import ShiftPlan
from app.simulation import generator
from app.sources import parser, streaming

ENGINE_VERSION = "replay-v2"
LEGACY_ENGINE_VERSION = "replay-v1"
PROFILE_ENGINE_VERSION = "replay-v3"
SPEEDS = (1, 60, 600, 5000)  # допустимые ускорения виртуального времени относительно реального
MAX_WALL_STEP = 1.0  # после простоя исполнителя часы не прыгают больше чем на секунду реального времени
# Сколько команда пользователя ждёт идущий шаг часов, прежде чем ответить 409 (значение SET LOCAL lock_timeout).
COMMAND_LOCK_TIMEOUT = "5s"

# Порядок событий с одинаковым available_at: сначала план смены, закрытие — раньше нового перехода,
# затем факты; сводка ОТК — последней, уже после закрытия смены.
_ORDER = {
    "shift": 0,
    "planned_break": 1,
    "shift_end": 2,
    "state_end": 2,
    "state_change": 3,
    "cycle": 4,
    "message": 5,
    "note": 6,
    "quality": 7,
}


@dataclass(frozen=True)
class TimedEvent:
    """Событие потока и момент, когда система о нём узнаёт (available_at, виртуальное время)."""

    available_at: datetime
    type: str
    row: dict


def publish_rows(by_schema: dict[str, list[dict]], *, engine_version: str = ENGINE_VERSION) -> list[TimedEvent]:
    """Модель публикации одной смены: когда система узнаёт о каждой строке CSV.

    На входе — строки смены по схемам (как в участнических CSV), на выходе — события,
    упорядоченные по available_at, затем по типу (_ORDER) и номеру цикла.
    """
    srow = by_schema["shifts"][0]
    start, end = parser.parse_datetime(srow["start"].strip()), parser.parse_datetime(srow["end"].strip())
    out = [TimedEvent(start, "shift", srow)]
    out += [TimedEvent(start, "planned_break", r) for r in by_schema.get("planned_breaks", [])]
    states = sorted(by_schema.get("states", []), key=lambda r: parser.parse_datetime(r["start"].strip()))
    for index, r in enumerate(states):
        # В начале наблюдения известен только переход; конец публикуется в свой момент.
        out.append(
            TimedEvent(
                parser.parse_datetime(r["start"].strip()),
                "state_change",
                {k: r[k] for k in ("machine_id", "shift_id", "record_id", "start", "state")},
            )
        )
        # Если наблюдения не соприкасаются, прошлое состояние нельзя продлевать через пробел.
        # Его фактический конец публикуется в свой момент, без предположений о состоянии дальше.
        observed_end = parser.parse_datetime(r["end"].strip())
        next_start = parser.parse_datetime(states[index + 1]["start"].strip()) if index + 1 < len(states) else end
        if engine_version != LEGACY_ENGINE_VERSION and observed_end < next_start:
            out.append(
                TimedEvent(observed_end, "state_end", {k: r[k] for k in ("machine_id", "shift_id", "record_id", "end")})
            )
    out += [TimedEvent(parser.parse_datetime(r["end"].strip()), "cycle", r) for r in by_schema.get("cycles", [])]
    out += [TimedEvent(parser.parse_datetime(r["time"].strip()), "message", r) for r in by_schema.get("messages", [])]
    out += [TimedEvent(parser.parse_datetime(r["end"].strip()), "note", r) for r in by_schema.get("notes", [])]
    out += [TimedEvent(end, "quality", r) for r in by_schema.get("quality", [])]
    out.append(
        TimedEvent(
            end, "shift_end", {"machine_id": srow["machine_id"], "shift_id": srow["shift_id"], "end": srow["end"]}
        )
    )
    out.sort(key=lambda e: (e.available_at, _ORDER[e.type], int(e.row.get("cycle_no", 0) or 0)))
    return out


def template_events(db: Session, shift: Shift, *, engine_version: str = ENGINE_VERSION) -> list[TimedEvent]:
    """Строит поток событий из исходных строк CSV смены-шаблона (RawRecord), без изменения значений."""
    # Только CSV хранит замкнутые интервалы шаблона. В потоке исходные строки — переходы,
    # передача их в publish_rows потеряла бы состояния и дала ложную сверку результатов.
    records = sources_crud.template_records(db, shift, legacy=engine_version == LEGACY_ENGINE_VERSION)
    by_schema: dict[str, list[dict]] = {}
    for schema, payload in records:
        by_schema.setdefault(schema, []).append(payload)
    if not by_schema.get("shifts"):
        raise HTTPException(
            422,
            {
                "code": "template_without_source_rows",
                "message": "Для воспроизведения нужна смена с исходными строками CSV.",
            },
        )
    return publish_rows(by_schema, engine_version=engine_version)


def scenario_product(db: Session, run: SimulationRun, machine_ext: str) -> str:
    """Восстановить изделие из принятых смен этой версии; при первом запуске взять из импорта."""
    saved = simulation_crud.previous_product(db, run.scenario_version_id, run.source_id)
    if saved is not None:
        return saved
    product = simulation_crud.imported_product(db, run.organization_id, machine_ext)
    return product or "Изделие"


def generator_version(engine_version: str) -> str:
    """Сохранённая версия движка задаёт и последовательность случайных событий после рестарта."""
    return {
        LEGACY_ENGINE_VERSION: generator.LEGACY_VERSION,
        ENGINE_VERSION: generator.MIXED_VERSION,
        PROFILE_ENGINE_VERSION: generator.GENERATOR_VERSION,
    }[engine_version]


def scenario_events(db: Session, run: SimulationRun) -> list[TimedEvent]:
    """Все события сценарного прогона: дни по расписанию, строки — от генератора, публикация — общая."""
    version = simulation_crud.get_scenario_version(db, run.scenario_version_id)
    spec = version.spec
    schedule = spec["schedule"]
    planned_seconds = (schedule["duration_minutes"] - schedule["break_minutes"]) * 60
    generator.check_cycle_budget(spec["duration_days"], planned_seconds, spec["baseline"]["ideal_cycle_s"])
    product = scenario_product(db, run, spec["machine_id"])
    out: list[TimedEvent] = []
    for plan in generator.schedule(spec, run.start_date):
        rows = generator.day_rows(
            spec, run.seed, plan, spec["machine_id"], product, version=generator_version(run.engine_version)
        )
        out += publish_rows(rows, engine_version=run.engine_version)
    return out


# События прогона строятся в памяти один раз и детерминированно, поэтому после рестарта их можно
# построить заново; в БД попадает только наступившее. Кеш свой у каждого процесса (API и исполнитель
# симуляции), блокировка — потому что внутри процесса к нему обращаются параллельные потоки.
_cache: dict[str, list[TimedEvent]] = {}
_lock = threading.Lock()


def _remember_events(db: Session, run_id: str, events: list[TimedEvent]) -> None:
    # API не обходит прогоны таймером. При добавлении плана освобождаем прошлые планы,
    # которые могли завершиться в другом процессе, и откатившиеся запуски.
    with _lock:
        cached = set(_cache)
    if cached:
        running = set(simulation_crud.running_cached_ids(db, cached))
        with _lock:
            for old_id in cached - running:
                _cache.pop(old_id, None)
    with _lock:
        _cache[run_id] = events


def events_for(db: Session, run: SimulationRun) -> list[TimedEvent]:
    """Полный упорядоченный список событий прогона (из кеша или построенный заново)."""
    with _lock:
        events = _cache.get(run.id)
    if events is None:
        events = (
            scenario_events(db, run)
            if run.kind == "scenario"
            else template_events(
                db, shifts_crud.get_shift(db, run.template_shift_id), engine_version=run.engine_version
            )
        )
        _remember_events(db, run.id, events)
    return events


def forget_events(keep: set[str]) -> None:
    """Освободить события прогонов не из keep: долгоживущий исполнитель не копит завершённые прогоны."""
    with _lock:
        for run_id in [k for k in _cache if k not in keep]:
            del _cache[run_id]


def _check_speed(speed: float | None) -> None:
    """Скорость — только из фиксированного списка SPEEDS."""
    if speed not in SPEEDS:
        raise HTTPException(422, {"code": "invalid_speed", "message": "Скорость: ×1, ×60, ×600 или ×5000."})


def _next_run_no(db: Session, org_id: str) -> int:
    """Порядковый номер нового прогона в организации — для slug и названия его источника."""
    # Нумерация общая для сценариев и воспроизведений одной организации.
    accounts_crud.lock_organization(db, org_id)
    count = simulation_crud.count_for_org(db, org_id)
    return (count or 0) + 1


def create_run(db: Session, org: Organization, template: Shift, speed: float, user_id: str) -> SimulationRun:
    """Запускает воспроизведение смены-шаблона в новом источнике (старые прогоны не перетираются)."""
    _check_speed(speed)
    run_no = _next_run_no(db, org.id)
    src = sources_crud.create_data_source(
        db,
        organization_id=org.id,
        slug=f"replay-{run_no:03d}",
        title=f"Эмулятор {template.external_id} · прогон {run_no}",
        kind="replay",
    )
    db.flush()
    evs = template_events(db, template)
    run = simulation_crud.create_simulation_run(
        db,
        organization_id=org.id,
        source_id=src.id,
        template_shift_id=template.id,
        kind="replay",
        engine_version=ENGINE_VERSION,
        speed=speed,
        virtual_start=evs[0].available_at,
        virtual_end=evs[-1].available_at,
        events_total=len(evs),
        last_wall=utcnow(),
        created_by=user_id,
    )
    db.flush()
    _remember_events(db, run.id, evs)
    advance(db, run, evs[0].available_at)  # задание смены известно сразу при запуске
    db.commit()
    return run


def create_scenario_run(
    db: Session, org: Organization, version: ScenarioVersion, speed: float, seed: int, start_date: str, user_id: str
) -> SimulationRun:
    """Запускает прогон опубликованной версии сценария с заданным seed в новом источнике."""
    _check_speed(speed)
    run_no = _next_run_no(db, org.id)
    suffix = f" · прогон {run_no}"
    src = sources_crud.create_data_source(
        db,
        organization_id=org.id,
        slug=f"sim-{run_no:03d}",
        title=version.spec["name"][: 128 - len(suffix)] + suffix,
        kind="simulation",
    )
    db.flush()
    # Границы часов и число событий — временные значения для обязательных колонок;
    # настоящие выставляются ниже, когда события построены по параметрам прогона.
    run = simulation_crud.create_simulation_run(
        db,
        organization_id=org.id,
        source_id=src.id,
        scenario_version_id=version.id,
        seed=seed,
        start_date=start_date,
        kind="scenario",
        engine_version=PROFILE_ENGINE_VERSION
        if generator.version_for(version.spec) == generator.GENERATOR_VERSION
        else ENGINE_VERSION,
        speed=speed,
        virtual_start=utcnow(),
        virtual_end=utcnow(),
        events_total=0,
        last_wall=utcnow(),
        created_by=user_id,
    )
    db.flush()
    evs = scenario_events(db, run)
    run.virtual_start = run.virtual_now = evs[0].available_at
    run.virtual_end = evs[-1].available_at
    run.events_total = len(evs)
    _remember_events(db, run.id, evs)
    advance(db, run, evs[0].available_at)
    db.commit()
    return run


def next_shift_plan(db: Session, run: SimulationRun, at: datetime) -> ShiftPlan | None:
    """Из расписания версии берём только окно и задание. Фактический выпуск остаётся неизвестным."""
    version = simulation_crud.get_scenario_version(db, run.scenario_version_id)
    for planned in generator.schedule(version.spec, run.start_date):
        if planned.start >= at:
            return ShiftPlan(planned.shift_id, planned.start, planned.end, version.spec["baseline"]["target_good"])
    return None


def _ingest(db: Session, run: SimulationRun, batch: list[TimedEvent]) -> None:
    """Отдаёт пачку в общий приём потока от имени источника прогона, с виртуальным available_at."""
    if not batch:
        return
    org = accounts_crud.get_organization(db, run.organization_id)
    src = sources_crud.get_data_source(db, run.source_id)
    streaming.ingest_events(
        db, org, src, [{"type": e.type, "row": e.row} for e in batch], [e.available_at for e in batch]
    )


def advance(db: Session, run: SimulationRun, target: datetime) -> int:
    """Доставляет все события с available_at <= target и переводит часы. Без commit.

    Часы двигаются в той же транзакции, что и приём, и не уходят дальше конца прогона.
    Возвращает число доставленных событий.
    """
    evs = events_for(db, run)
    target = min(target, run.virtual_end)
    end_idx = run.cursor
    while end_idx < len(evs) and evs[end_idx].available_at <= target:
        end_idx += 1
    batch = evs[run.cursor : end_idx]
    if run.kind == "scenario":
        # Пачка режется при закрытии смены и публикации качества: прогноз проверяется в свой момент,
        # видя только то, что уже принято к этой отсечке (ADR-0011). Прогнозу передаются явные
        # отсечка и план следующей смены; о сценарии и генераторе он не знает.
        chunk_start = 0
        closing_at = None
        quality_at = None
        for i, e in enumerate(batch):
            if e.type == "shift_end":
                closing_at = e.available_at
            elif e.type == "quality":
                quality_at = e.available_at
            # Резать можно только после последнего события данного момента, иначе сводка ОТК,
            # опубликованная в тот же момент, что и shift_end, не попала бы в закрытую смену.
            last_at_time = i + 1 == len(batch) or batch[i + 1].available_at > e.available_at
            if last_at_time and e.available_at in (closing_at, quality_at):
                _ingest(db, run, batch[chunk_start : i + 1])
                run.virtual_now = max(run.virtual_now, e.available_at)  # факты следующего момента пока скрыты
                if closing_at == e.available_at:
                    forecasting.on_shift_closed(
                        db,
                        run.organization_id,
                        run.id,
                        run.source_id,
                        cutoff=e.available_at,
                        next_plan=next_shift_plan(db, run, e.available_at),
                    )
                else:
                    # Сводка может прийти между закрытиями. Она уточняет факт прошлой смены;
                    # выпускать новый прогноз в этот момент оснований нет.
                    forecasting.evaluate_due(db, run.id, run.source_id, e.available_at)
                chunk_start = i + 1
                closing_at = quality_at = None
        _ingest(db, run, batch[chunk_start:])
    else:
        _ingest(db, run, batch)
    run.consecutive_tick_failures = 0
    run.cursor = end_idx
    run.virtual_now = max(run.virtual_now, target)
    if run.cursor >= len(evs) and run.virtual_now >= run.virtual_end:
        run.status = "completed"
        run.finished_at = utcnow()
    return len(batch)


def tick(db: Session, run: SimulationRun, wall_now: datetime | None = None) -> int:
    """Один шаг часов: на прошедшее реальное время × скорость (не больше MAX_WALL_STEP за шаг). Без commit.

    Если приём отклонил событие, шаг откатывается, а прогон получает статус failed с кодом ошибки.
    """
    wall_now = wall_now or utcnow()
    if run.status != "running":
        return 0
    last = run.last_wall or wall_now
    # Поздний шаг второго исполнителя не должен возвращать last_wall назад:
    # следующий шаг иначе второй раз начислит уже прошедшее время.
    if wall_now < last:
        return 0
    wall_dt = min((wall_now - last).total_seconds(), MAX_WALL_STEP)
    # Блокировка прогона взята вызывающим до SAVEPOINT. Откат частичной поставки сохраняет её:
    # итог шага записывается под той же блокировкой, что и исходные часы.
    try:
        with db.begin_nested():
            run.last_wall = wall_now
            delivered = advance(db, run, run.virtual_now + timedelta(seconds=wall_dt * run.speed))
    except streaming.StreamError as exc:
        run.status = "failed"
        run.error = f"Событие отклонено приёмом: {exc.code}"
        run.finished_at = utcnow()
        return 0
    return delivered


def command(db: Session, run: SimulationRun, action: str, speed: float | None = None) -> SimulationRun:
    """Команды владельца прогона: pause, resume, speed, next_shift, finish. Завершённый прогон — 409.

    Команда выполняется под блокировкой строки прогона: идущий шаг исполнителя симуляции она
    дожидается (не дольше COMMAND_LOCK_TIMEOUT, иначе 409), поэтому не проигрывает ему гонку.
    """
    try:
        simulation_crud.set_command_lock_timeout(db, COMMAND_LOCK_TIMEOUT)
        run = lock_run(db, run.id)
    except OperationalError as exc:
        if not isinstance(exc.orig, LockNotAvailable):
            raise
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Прогон сейчас продвигается. Повторите команду."}
        ) from None
    if run.status in ("completed", "failed"):
        raise HTTPException(409, {"code": "run_finished", "message": "Прогон уже завершён. Запустите новый."})
    if action in ("pause", "speed", "finish", "next_shift"):
        tick(db, run)  # зафиксировать согласованную границу перед изменением
        if run.status in ("completed", "failed"):
            # Последний шаг мог завершить прогон прямо во время команды.
            db.commit()
            return run
    if action == "pause":
        run.status = "paused"
    elif action == "resume":
        if run.status == "paused":
            # Отсчёт начинается при выходе из паузы. Повтор до следующего тика сохраняет прошедшее время.
            run.status = "running"
            run.last_wall = utcnow()
    elif action == "speed":
        _check_speed(speed)
        run.speed = speed
    elif action == "finish":
        advance(db, run, run.virtual_end)  # «до конца»: доставить остаток в том же порядке
    elif action == "next_shift":
        # до конца ближайшей смены, которая ещё не закрыта, затем пауза
        ends = sorted({e.available_at for e in events_for(db, run) if e.type == "shift_end"})
        target = next((t for t in ends if t > run.virtual_now), run.virtual_end)
        advance(db, run, target)
        if run.status != "completed":
            run.status = "paused"
    else:
        raise HTTPException(422, {"code": "unknown_command", "message": "Неизвестная команда."})
    db.commit()
    return run
