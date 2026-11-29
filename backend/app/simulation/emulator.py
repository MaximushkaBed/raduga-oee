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

import logging
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.db.models.accounts import Organization
from app.db.models.equipment import Machine
from app.db.models.shifts import Shift
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource, RawRecord
from app.db.session import session_factory
from app.db.types import utcnow
from app.forecasts import forecasting
from app.forecasts.baseline import ShiftPlan
from app.sources import parser, streaming

ENGINE_VERSION = "replay-v1"
SPEEDS = (1, 60, 600, 5000)  # допустимые ускорения виртуального времени относительно реального
TICK_SECONDS = 0.25  # период фонового движка, с реального времени
MAX_WALL_STEP = 1.0  # после простоя сервера часы не прыгают больше чем на секунду реального времени
MAX_CONSECUTIVE_FAILURES = 20  # ≈5 с ошибок подряд (20 × TICK_SECONDS) — прогон помечается failed

log = logging.getLogger("raduga.engine")

# Порядок событий с одинаковым available_at: сначала план смены, закрытие — раньше нового перехода,
# затем факты; сводка ОТК — последней, уже после закрытия смены.
_ORDER = {
    "shift": 0,
    "planned_break": 1,
    "shift_end": 2,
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


def publish_rows(by_schema: dict[str, list[dict]]) -> list[TimedEvent]:
    """Модель публикации одной смены: когда система узнаёт о каждой строке CSV.

    На входе — строки смены по схемам (как в участнических CSV), на выходе — события,
    упорядоченные по available_at, затем по типу (_ORDER) и номеру цикла.
    """
    srow = by_schema["shifts"][0]
    start, end = parser.parse_datetime(srow["start"]), parser.parse_datetime(srow["end"])
    out = [TimedEvent(start, "shift", srow)]
    out += [TimedEvent(start, "planned_break", r) for r in by_schema.get("planned_breaks", [])]
    for r in by_schema.get("states", []):
        # Поле end не публикуется: конец состояния станет известен только со следующим переходом.
        out.append(
            TimedEvent(
                parser.parse_datetime(r["start"]),
                "state_change",
                {k: r[k] for k in ("machine_id", "shift_id", "record_id", "start", "state")},
            )
        )
    out += [TimedEvent(parser.parse_datetime(r["end"]), "cycle", r) for r in by_schema.get("cycles", [])]
    out += [TimedEvent(parser.parse_datetime(r["time"]), "message", r) for r in by_schema.get("messages", [])]
    out += [TimedEvent(parser.parse_datetime(r["end"]), "note", r) for r in by_schema.get("notes", [])]
    out += [TimedEvent(end, "quality", r) for r in by_schema.get("quality", [])]
    out.append(
        TimedEvent(
            end, "shift_end", {"machine_id": srow["machine_id"], "shift_id": srow["shift_id"], "end": srow["end"]}
        )
    )
    out.sort(key=lambda e: (e.available_at, _ORDER[e.type], int(e.row.get("cycle_no", 0) or 0)))
    return out


def template_events(db: Session, shift: Shift) -> list[TimedEvent]:
    """Строит поток событий из исходных строк CSV смены-шаблона (RawRecord), без изменения значений."""
    raws = db.scalars(select(RawRecord).where(RawRecord.source_id == shift.source_id)).all()
    mine = [
        r
        for r in raws
        if r.payload.get("shift_id") == shift.external_id and r.payload.get("machine_id") == shift.machine.external_id
    ]
    by_schema: dict[str, list[dict]] = {}
    for r in mine:
        by_schema.setdefault(r.schema, []).append(dict(r.payload))
    if not by_schema.get("shifts"):
        raise HTTPException(
            422,
            {
                "code": "template_without_source_rows",
                "message": "У смены-шаблона нет исходных строк для воспроизведения.",
            },
        )
    return publish_rows(by_schema)


def scenario_product(db: Session, org_id: str, machine_ext: str) -> str:
    """Изделие для синтетических смен — как в последней смене станка; без истории — «Изделие»."""
    mc = db.scalar(select(Machine).where(Machine.organization_id == org_id, Machine.external_id == machine_ext))
    sh = db.scalar(select(Shift).where(Shift.machine_id == mc.id).order_by(Shift.start.desc()).limit(1)) if mc else None
    return sh.product if sh else "Изделие"


def scenario_events(db: Session, run: SimulationRun) -> list[TimedEvent]:
    """Все события сценарного прогона: дни по расписанию, строки — от генератора, публикация — общая."""
    from app.simulation import generator

    version = db.get(ScenarioVersion, run.scenario_version_id)
    spec = version.spec
    product = scenario_product(db, run.organization_id, spec["machine_id"])
    out: list[TimedEvent] = []
    for plan in generator.schedule(spec, run.start_date):
        out += publish_rows(generator.day_rows(spec, run.seed, plan, spec["machine_id"], product))
    return out


# События прогона строятся в памяти один раз и детерминированно, поэтому после рестарта их можно
# построить заново; в БД попадает только наступившее. Блокировка — потому что к кешу обращаются
# и фоновый движок, и обработчики запросов API.
_cache: dict[str, list[TimedEvent]] = {}
_lock = threading.Lock()


def events_for(db: Session, run: SimulationRun) -> list[TimedEvent]:
    """Полный упорядоченный список событий прогона (из кеша или построенный заново)."""
    with _lock:
        if run.id not in _cache:
            _cache[run.id] = (
                scenario_events(db, run)
                if run.kind == "scenario"
                else template_events(db, db.get(Shift, run.template_shift_id))
            )
        return _cache[run.id]


def _check_speed(speed: float | None) -> None:
    """Скорость — только из фиксированного списка SPEEDS."""
    if speed not in SPEEDS:
        raise HTTPException(422, {"code": "invalid_speed", "message": "Скорость: ×1, ×60, ×600 или ×5000."})


def _next_run_no(db: Session, org_id: str) -> int:
    """Порядковый номер нового прогона в организации — для slug и названия его источника."""
    count = db.scalar(select(func.count()).select_from(SimulationRun).where(SimulationRun.organization_id == org_id))
    return (count or 0) + 1


def create_run(db: Session, org: Organization, template: Shift, speed: float, user_id: str) -> SimulationRun:
    """Запускает воспроизведение смены-шаблона в новом источнике (старые прогоны не перетираются)."""
    _check_speed(speed)
    run_no = _next_run_no(db, org.id)
    src = DataSource(
        organization_id=org.id,
        slug=f"replay-{run_no:03d}",
        title=f"Эмулятор {template.external_id} · прогон {run_no}",
        kind="replay",
    )
    db.add(src)
    db.flush()
    evs = template_events(db, template)
    run = SimulationRun(
        organization_id=org.id,
        source_id=src.id,
        template_shift_id=template.id,
        kind="replay",
        engine_version=ENGINE_VERSION,
        status="running",
        speed=speed,
        virtual_start=evs[0].available_at,
        virtual_end=evs[-1].available_at,
        virtual_now=evs[0].available_at,
        cursor=0,
        events_total=len(evs),
        last_wall=utcnow(),
        created_by=user_id,
    )
    db.add(run)
    db.flush()
    with _lock:
        _cache[run.id] = evs
    advance(db, run, evs[0].available_at)  # задание смены известно сразу при запуске
    db.commit()
    return run


def create_scenario_run(
    db: Session, org: Organization, version: ScenarioVersion, speed: float, seed: int, start_date: str, user_id: str
) -> SimulationRun:
    """Запускает прогон опубликованной версии сценария с заданным seed в новом источнике."""
    _check_speed(speed)
    run_no = _next_run_no(db, org.id)
    src = DataSource(
        organization_id=org.id,
        slug=f"sim-{run_no:03d}",
        title=f"{version.spec['name']} · прогон {run_no}",
        kind="simulation",
    )
    db.add(src)
    db.flush()
    # Границы часов и число событий — временные значения для обязательных колонок;
    # настоящие выставляются ниже, когда события построены по параметрам прогона.
    run = SimulationRun(
        organization_id=org.id,
        source_id=src.id,
        scenario_version_id=version.id,
        seed=seed,
        start_date=start_date,
        kind="scenario",
        engine_version=ENGINE_VERSION,
        status="running",
        speed=speed,
        virtual_start=utcnow(),
        virtual_end=utcnow(),
        virtual_now=utcnow(),
        cursor=0,
        events_total=0,
        last_wall=utcnow(),
        created_by=user_id,
    )
    db.add(run)
    db.flush()
    evs = scenario_events(db, run)
    run.virtual_start = run.virtual_now = evs[0].available_at
    run.virtual_end = evs[-1].available_at
    run.events_total = len(evs)
    with _lock:
        _cache[run.id] = evs
    advance(db, run, evs[0].available_at)
    db.commit()
    return run


def next_shift_plan(db: Session, run: SimulationRun, at: datetime) -> ShiftPlan | None:
    """Из расписания версии берём только окно и задание. Фактический выпуск остаётся неизвестным."""
    from app.simulation import generator

    version = db.get(ScenarioVersion, run.scenario_version_id)
    for planned in generator.schedule(version.spec, run.start_date):
        if planned.start >= at:
            return ShiftPlan(planned.shift_id, planned.start, planned.end, version.spec["baseline"]["target_good"])
    return None


def _ingest(db: Session, run: SimulationRun, batch: list[TimedEvent]) -> None:
    """Отдаёт пачку в общий приём потока от имени источника прогона, с виртуальным available_at."""
    if not batch:
        return
    org = db.get(Organization, run.organization_id)
    src = db.get(DataSource, run.source_id)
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
        # Пачка режется на границах закрытия смен: прогноз выпускается и проверяется в свой момент,
        # видя только то, что уже принято к этой отсечке (ADR-0011). Прогнозу передаются явные
        # отсечка и план следующей смены; о сценарии и генераторе он не знает.
        chunk_start = 0
        for i, e in enumerate(batch):
            # Резать можно только после последнего события данного момента, иначе сводка ОТК,
            # опубликованная в тот же момент, что и shift_end, не попала бы в закрытую смену.
            last_at_time = i + 1 == len(batch) or batch[i + 1].available_at > e.available_at
            if last_at_time and any(
                x.type == "shift_end" and x.available_at == e.available_at for x in batch[chunk_start : i + 1]
            ):
                _ingest(db, run, batch[chunk_start : i + 1])
                run.virtual_now = max(run.virtual_now, e.available_at)  # часы на момент закрытия смены, не дальше
                forecasting.on_shift_closed(
                    db,
                    run.organization_id,
                    run.id,
                    run.source_id,
                    cutoff=e.available_at,
                    next_plan=next_shift_plan(db, run, e.available_at),
                )
                chunk_start = i + 1
        _ingest(db, run, batch[chunk_start:])
    else:
        _ingest(db, run, batch)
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
    # Отрицательный шаг (часы сервера ушли назад) считается нулевым.
    wall_dt = min(max((wall_now - last).total_seconds(), 0.0), MAX_WALL_STEP)
    run.last_wall = wall_now
    try:
        delivered = advance(db, run, run.virtual_now + timedelta(seconds=wall_dt * run.speed))
    except streaming.StreamError as e:
        db.rollback()
        run = db.get(SimulationRun, run.id)
        run.status = "failed"
        run.error = f"Событие отклонено приёмом: {e.code}"
        delivered = 0
    return delivered


def command(db: Session, run: SimulationRun, action: str, speed: float | None = None) -> SimulationRun:
    """Команды владельца прогона: pause, resume, speed, next_shift, finish. Завершённый прогон — 409."""
    if run.status in ("completed", "failed"):
        raise HTTPException(409, {"code": "run_finished", "message": "Прогон уже завершён. Запустите новый."})
    if action in ("pause", "speed", "finish", "next_shift"):
        tick(db, run)  # зафиксировать согласованную границу перед изменением
    if action == "pause":
        run.status = "paused"
    elif action == "resume":
        run.status = "running"
        run.last_wall = utcnow()  # время на паузе не должно превратиться в скачок часов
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


class Engine:
    """Фоновый поток внутри процесса API: каждые TICK_SECONDS продвигает прогоны в статусе running.

    Состояние часов хранится в БД, поэтому после рестарта прогон продолжается с того же места.
    Одновременная команда пользователя защищена оптимистической блокировкой строки прогона.
    """

    def __init__(self):
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._failures: dict[str, int] = {}  # run_id → число ошибок тика подряд

    def start(self):
        if self._thread is None:
            self._thread = threading.Thread(target=self._loop, name="replay-engine", daemon=True)
            self._thread.start()

    def stop(self):
        self._stop.set()

    def _loop(self):
        while not self._stop.is_set():
            try:
                db = session_factory()()
                try:
                    ids = db.scalars(select(SimulationRun.id).where(SimulationRun.status == "running")).all()
                    for run_id in ids:
                        try:
                            run = db.get(SimulationRun, run_id)
                            tick(db, run)
                            db.commit()
                            self._failures.pop(run_id, None)
                        except StaleDataError:
                            db.rollback()  # команда пользователя изменила прогон одновременно — повторим на следующем тике
                        except Exception as exc:  # noqa: BLE001 - ошибка не должна убить поток; повторы ограничены
                            db.rollback()
                            n = self._failures[run_id] = self._failures.get(run_id, 0) + 1
                            log.exception("tick failed for run %s (%d подряд)", run_id, n)
                            if n >= MAX_CONSECUTIVE_FAILURES:
                                self._mark_failed(run_id, exc)
                        db.expire_all()  # следующий прогон читается из БД, а не из кеша сессии
                finally:
                    db.close()
            except Exception:  # noqa: BLE001 - поток не должен умирать
                log.exception("engine loop error")
            time.sleep(TICK_SECONDS)

    def _mark_failed(self, run_id: str, exc: Exception) -> None:
        """Переводит прогон в failed с текстом ошибки, в отдельной сессии — основная только что откатилась."""
        db = session_factory()()
        try:
            run = db.get(SimulationRun, run_id)
            if run is not None and run.status == "running":
                run.status = "failed"
                run.error = f"Прогон остановлен после повторяющихся ошибок: {type(exc).__name__}: {exc}"[:500]
                db.commit()
            self._failures.pop(run_id, None)
        except Exception:  # noqa: BLE001
            db.rollback()
            log.exception("cannot mark run %s failed", run_id)
        finally:
            db.close()


engine = Engine()
