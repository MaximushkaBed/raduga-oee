"""Эмулятор одного ТПА: воспроизводит смену-шаблон (S01) в ускоренном времени.

События поступают в систему в порядке возникновения через тот же приём, что и внешний поток
(streaming.ingest_events), в отдельный источник. Модель публикации (architecture.md, «Три времени»):
задание и график перерывов известны с начала смены; состояние — в момент входа в него (конец неизвестен
до выхода); цикл — в момент завершения; сообщение — в свой момент; запись мастера — в конце своего
интервала; сводка качества whole_shift — в конце смены.

Виртуальные часы никогда не опережают принятые события: продвижение часов и приём пачки событий
выполняются в одной транзакции. Скорость и частота тиков не меняют итог.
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

from . import ingestion, streaming
from . import models as m
from .db import session_factory, utcnow

ENGINE_VERSION = "replay-v1"
SPEEDS = (1, 60, 600, 5000)
TICK_SECONDS = 0.25
MAX_WALL_STEP = 1.0  # после простоя сервера часы не прыгают больше чем на секунду реального времени

# порядок событий в один и тот же момент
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
    available_at: datetime
    type: str
    row: dict


def publish_rows(by_schema: dict[str, list[dict]]) -> list[TimedEvent]:
    """Модель публикации одной смены: когда система узнаёт о каждой строке (architecture.md, «Три времени»)."""
    srow = by_schema["shifts"][0]
    start, end = ingestion._parse_dt(srow["start"]), ingestion._parse_dt(srow["end"])
    out = [TimedEvent(start, "shift", srow)]
    out += [TimedEvent(start, "planned_break", r) for r in by_schema.get("planned_breaks", [])]
    for r in by_schema.get("states", []):
        out.append(
            TimedEvent(
                ingestion._parse_dt(r["start"]),
                "state_change",
                {k: r[k] for k in ("machine_id", "shift_id", "record_id", "start", "state")},
            )
        )
    out += [TimedEvent(ingestion._parse_dt(r["end"]), "cycle", r) for r in by_schema.get("cycles", [])]
    out += [TimedEvent(ingestion._parse_dt(r["time"]), "message", r) for r in by_schema.get("messages", [])]
    out += [TimedEvent(ingestion._parse_dt(r["end"]), "note", r) for r in by_schema.get("notes", [])]
    out += [TimedEvent(end, "quality", r) for r in by_schema.get("quality", [])]
    out.append(
        TimedEvent(
            end, "shift_end", {"machine_id": srow["machine_id"], "shift_id": srow["shift_id"], "end": srow["end"]}
        )
    )
    out.sort(key=lambda e: (e.available_at, _ORDER[e.type], int(e.row.get("cycle_no", 0) or 0)))
    return out


def template_events(db: Session, shift: m.Shift) -> list[TimedEvent]:
    """Строит поток событий из исходных строк CSV смены-шаблона (RawRecord), без изменения значений."""
    raws = db.scalars(select(m.RawRecord).where(m.RawRecord.source_id == shift.source_id)).all()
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
    mc = db.scalar(select(m.Machine).where(m.Machine.organization_id == org_id, m.Machine.external_id == machine_ext))
    sh = (
        db.scalar(select(m.Shift).where(m.Shift.machine_id == mc.id).order_by(m.Shift.start.desc()).limit(1))
        if mc
        else None
    )
    return sh.product if sh else "Изделие"


def scenario_events(db: Session, run: m.SimulationRun) -> list[TimedEvent]:
    from . import generator

    version = db.get(m.ScenarioVersion, run.scenario_version_id)
    spec = version.spec
    product = scenario_product(db, run.organization_id, spec["machine_id"])
    out: list[TimedEvent] = []
    for plan in generator.schedule(spec, run.start_date):
        out += publish_rows(generator.day_rows(spec, run.seed, plan, spec["machine_id"], product))
    return out


_cache: dict[str, list[TimedEvent]] = {}
_lock = threading.Lock()


def events_for(db: Session, run: m.SimulationRun) -> list[TimedEvent]:
    with _lock:
        if run.id not in _cache:
            _cache[run.id] = (
                scenario_events(db, run)
                if run.kind == "scenario"
                else template_events(db, db.get(m.Shift, run.template_shift_id))
            )
        return _cache[run.id]


def create_run(db: Session, org: m.Organization, template: m.Shift, speed: float, user_id: str) -> m.SimulationRun:
    if speed not in SPEEDS:
        raise HTTPException(422, {"code": "invalid_speed", "message": "Скорость: ×1, ×60, ×600 или ×5000."})
    n = (
        db.scalar(select(func.count()).select_from(m.SimulationRun).where(m.SimulationRun.organization_id == org.id))
        or 0
    ) + 1
    src = m.DataSource(
        organization_id=org.id,
        slug=f"replay-{n:03d}",
        title=f"Эмулятор {template.external_id} · прогон {n}",
        kind="replay",
    )
    db.add(src)
    db.flush()
    evs = template_events(db, template)
    run = m.SimulationRun(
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
    db: Session, org: m.Organization, version: m.ScenarioVersion, speed: float, seed: int, start_date: str, user_id: str
) -> m.SimulationRun:
    if speed not in SPEEDS:
        raise HTTPException(422, {"code": "invalid_speed", "message": "Скорость: ×1, ×60, ×600 или ×5000."})
    n = (
        db.scalar(select(func.count()).select_from(m.SimulationRun).where(m.SimulationRun.organization_id == org.id))
        or 0
    ) + 1
    src = m.DataSource(
        organization_id=org.id, slug=f"sim-{n:03d}", title=f"{version.spec['name']} · прогон {n}", kind="simulation"
    )
    db.add(src)
    db.flush()
    run = m.SimulationRun(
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


def _ingest(db: Session, run: m.SimulationRun, batch: list[TimedEvent]) -> None:
    if not batch:
        return
    org = db.get(m.Organization, run.organization_id)
    src = db.get(m.DataSource, run.source_id)
    streaming.ingest_events(
        db, org, src, [{"type": e.type, "row": e.row} for e in batch], [e.available_at for e in batch]
    )


def advance(db: Session, run: m.SimulationRun, target: datetime) -> int:
    """Доставляет все события с available_at <= target и переводит часы. Без commit."""
    evs = events_for(db, run)
    target = min(target, run.virtual_end)
    j = run.cursor
    while j < len(evs) and evs[j].available_at <= target:
        j += 1
    batch = evs[run.cursor : j]
    if run.kind == "scenario":
        # Пачка режется на границах закрытия смен: прогноз выпускается и проверяется в свой момент,
        # видя только то, что уже принято к этой отсечке.
        from . import forecasting

        k = 0
        for i, e in enumerate(batch):
            last_at_time = i + 1 == len(batch) or batch[i + 1].available_at > e.available_at
            if last_at_time and any(
                x.type == "shift_end" and x.available_at == e.available_at for x in batch[k : i + 1]
            ):
                _ingest(db, run, batch[k : i + 1])
                run.virtual_now = max(run.virtual_now, e.available_at)  # часы на момент закрытия смены, не дальше
                forecasting.on_shift_closed(db, run, e.available_at)
                k = i + 1
        _ingest(db, run, batch[k:])
    else:
        _ingest(db, run, batch)
    run.cursor = j
    run.virtual_now = max(run.virtual_now, target)
    if run.cursor >= len(evs) and run.virtual_now >= run.virtual_end:
        run.status = "completed"
        run.finished_at = utcnow()
    return len(batch)


def tick(db: Session, run: m.SimulationRun, wall_now: datetime | None = None) -> int:
    wall_now = wall_now or utcnow()
    if run.status != "running":
        return 0
    last = run.last_wall or wall_now
    dt = min(max((wall_now - last).total_seconds(), 0.0), MAX_WALL_STEP)
    run.last_wall = wall_now
    try:
        n = advance(db, run, run.virtual_now + timedelta(seconds=dt * run.speed))
    except streaming.StreamError as e:
        db.rollback()
        run = db.get(m.SimulationRun, run.id)
        run.status = "failed"
        run.error = f"Событие отклонено приёмом: {e.code}"
        n = 0
    return n


def command(db: Session, run: m.SimulationRun, action: str, speed: float | None = None) -> m.SimulationRun:
    """Команды владельца прогона: pause, resume, speed, next_shift, finish."""
    if run.status in ("completed", "failed"):
        raise HTTPException(409, {"code": "run_finished", "message": "Прогон уже завершён. Запустите новый."})
    if action in ("pause", "speed", "finish", "next_shift"):
        tick(db, run)  # зафиксировать согласованную границу перед изменением
    if action == "pause":
        run.status = "paused"
    elif action == "resume":
        run.status = "running"
        run.last_wall = utcnow()
    elif action == "speed":
        if speed not in SPEEDS:
            raise HTTPException(422, {"code": "invalid_speed", "message": "Скорость: ×1, ×60, ×600 или ×5000."})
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


MAX_CONSECUTIVE_FAILURES = 20  # ≈5 с подряд ошибок — прогон помечается failed с текстом ошибки
log = logging.getLogger("raduga.engine")


class Engine:
    """Фоновый поток внутри процесса API: продвигает прогоны в статусе running."""

    def __init__(self):
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._failures: dict[str, int] = {}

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
                    ids = db.scalars(select(m.SimulationRun.id).where(m.SimulationRun.status == "running")).all()
                    for run_id in ids:
                        try:
                            run = db.get(m.SimulationRun, run_id)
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
                        db.expire_all()
                finally:
                    db.close()
            except Exception:  # noqa: BLE001 - поток не должен умирать
                log.exception("engine loop error")
            time.sleep(TICK_SECONDS)

    def _mark_failed(self, run_id: str, exc: Exception) -> None:
        db = session_factory()()
        try:
            run = db.get(m.SimulationRun, run_id)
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
