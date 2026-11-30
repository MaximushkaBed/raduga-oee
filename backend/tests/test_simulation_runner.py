"""Отдельный исполнитель симуляции (ADR-0015): шаги часов и ручные команды не мешают друг другу.

Часы двигает SimulationRunner — та же операция, что в процессе `python -m app.simulation.runner`.
Команда пользователя ждёт идущий шаг под блокировкой строки прогона, а не получает 409; шаги
нескольких исполнителей не продвигают часы дважды.
"""

import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Event, Thread

from sqlalchemy import select, update

from app.db import session as dbmod
from app.db.models.simulation import SimulationRun
from app.db.types import utcnow
from app.simulation import emulator
from app.simulation.runner import SimulationRunner

ORG = "/api/v1/organizations/raduga-demo"
BACKEND = Path(__file__).resolve().parents[1]


def _start(c, speed=600):
    s01 = next(
        s for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if s["external_id"] == "S01"
    )
    r = c.post(f"{ORG}/runs", json={"template_shift_id": s01["id"], "speed": speed})
    assert r.status_code == 201, r.text
    return r.json()


def _run(run_id) -> SimulationRun:
    with dbmod.session_factory()() as db:
        return db.get(SimulationRun, run_id)


def _hold_row(conn, run_id):
    """Держать строку прогона так, как её держит идущий шаг часов."""
    conn.execute(select(SimulationRun.id).where(SimulationRun.id == run_id).with_for_update())


def test_runner_does_not_credit_the_same_wall_time_twice(as_user):
    run = _start(as_user("sergey"), speed=60)
    runner = SimulationRunner()
    wall = _run(run["id"]).last_wall + timedelta(seconds=1)
    runner.tick_run(run["id"], wall)
    current = _run(run["id"])
    runner.tick_run(run["id"], wall - timedelta(milliseconds=500))
    runner.tick_run(run["id"], wall)
    after = _run(run["id"])
    assert after.last_wall == current.last_wall and after.virtual_now == current.virtual_now


def test_repeated_resume_preserves_elapsed_running_time(as_user, monkeypatch):
    """Повтор команды после паузы сохраняет всё рабочее время до следующего шага исполнителя."""
    c = as_user("sergey")
    run_id = _start(c, speed=60)["id"]
    url = f"{ORG}/runs/{run_id}/commands"
    wall = _run(run_id).last_wall
    monkeypatch.setattr(emulator, "utcnow", lambda: wall)
    assert c.post(url, json={"action": "pause"}).json()["status"] == "paused"
    paused = _run(run_id)

    wall += timedelta(minutes=5)
    resumed_at = wall
    assert c.post(url, json={"action": "resume"}).json()["status"] == "running"
    wall += timedelta(milliseconds=750)
    assert c.post(url, json={"action": "resume"}).json()["status"] == "running"

    assert SimulationRunner().tick_run(run_id, resumed_at + timedelta(seconds=1))
    assert _run(run_id).virtual_now == paused.virtual_now + timedelta(seconds=60)


def test_runner_advances_running_run_and_skips_locked_one(as_user):
    c = as_user("sergey")
    run = _start(c, speed=600)
    with dbmod.session_factory().begin() as db:
        db.execute(
            update(SimulationRun).where(SimulationRun.id == run["id"]).values(last_wall=utcnow() - timedelta(seconds=1))
        )
    runner = SimulationRunner()
    with dbmod.engine().connect() as holder:
        _hold_row(holder, run["id"])
        assert runner.tick_run(run["id"]) is False  # занятый прогон пропущен без ожидания
        holder.rollback()
    before = _run(run["id"])
    assert runner.tick_run(run["id"]) is True
    after = _run(run["id"])
    assert after.virtual_now > before.virtual_now and after.cursor >= before.cursor
    assert after.revision > before.revision  # шаг записан в строку прогона


def test_command_waits_for_running_step_instead_of_conflict(as_user):
    """Команда, пришедшая во время шага, дожидается его и применяется с первого раза."""
    c = as_user("sergey")
    run = _start(c, speed=600)
    url = f"{ORG}/runs/{run['id']}/commands"
    with dbmod.engine().connect() as holder, ThreadPoolExecutor(1) as pool:
        _hold_row(holder, run["id"])
        pending = pool.submit(c.post, url, json={"action": "speed", "speed": 5000})
        time.sleep(0.5)
        assert not pending.done()  # ждёт блокировку, а не отвечает 409
        holder.rollback()
        response = pending.result(timeout=10)
    assert response.status_code == 200, response.text
    assert response.json()["speed"] == 5000 and response.json()["status"] == "running"


def test_command_gives_up_with_409_after_lock_timeout(as_user, monkeypatch):
    c = as_user("sergey")
    run = _start(c, speed=600)
    monkeypatch.setattr(emulator, "COMMAND_LOCK_TIMEOUT", "200ms")
    with dbmod.engine().connect() as holder:
        _hold_row(holder, run["id"])
        r = c.post(f"{ORG}/runs/{run['id']}/commands", json={"action": "pause"})
        holder.rollback()
    assert r.status_code == 409 and r.json()["error"]["code"] == "version_conflict"
    assert _run(run["id"]).status == "running"  # отказ ничего не изменил
    assert c.post(f"{ORG}/runs/{run['id']}/commands", json={"action": "pause"}).json()["status"] == "paused"


def test_commands_apply_while_runner_ticks_concurrently(as_user):
    """Сценарий браузерной приёмки: ×600 → ×5000, пауза, продолжение, пока исполнитель шагает."""
    c = as_user("sergey")
    run = _start(c, speed=600)
    url = f"{ORG}/runs/{run['id']}/commands"
    stop, errors = Event(), []
    runner = SimulationRunner()

    def ticking():
        while not stop.is_set():
            try:
                runner.tick_run(run["id"])
            except Exception as exc:  # noqa: BLE001 - собрать и проверить в тесте
                errors.append(exc)
            time.sleep(0.005)

    thread = Thread(target=ticking)
    thread.start()
    try:
        commands = [
            {"action": "speed", "speed": 5000},
            {"action": "pause"},
            {"action": "resume"},
            {"action": "speed", "speed": 60},
            {"action": "speed", "speed": 600},
        ] * 3
        statuses = [c.post(url, json=body).status_code for body in commands]
    finally:
        stop.set()
        thread.join(10)
    assert statuses == [200] * len(commands) and not errors
    assert _run(run["id"]).consecutive_tick_failures == 0
    done = c.post(url, json={"action": "finish"}).json()
    assert done["status"] == "completed" and done["events_delivered"] == done["events_total"]
    assert done["comparison"]["identical"] is True  # итог прежний: 76 %, 1 368 годных, 2 остановки


def test_two_runners_do_not_advance_clock_twice(as_user):
    c = as_user("sergey")
    run = _start(c, speed=60)
    t0 = utcnow()
    with dbmod.session_factory().begin() as db:
        db.execute(update(SimulationRun).where(SimulationRun.id == run["id"]).values(last_wall=t0))
    before = _run(run["id"]).virtual_now
    first, second = SimulationRunner(), SimulationRunner()
    assert first.tick_run(run["id"], wall_now=t0 + timedelta(seconds=1))
    assert second.tick_run(run["id"], wall_now=t0 + timedelta(seconds=1))
    # второй исполнитель видит уже сдвинутый last_wall: прошло 0 с, часы не сдвигаются ещё раз
    assert _run(run["id"]).virtual_now - before == timedelta(seconds=60)


def test_parallel_runners_keep_clock_at_wall_speed(as_user):
    c = as_user("sergey")
    run = _start(c, speed=60)
    with dbmod.session_factory().begin() as db:
        db.execute(update(SimulationRun).where(SimulationRun.id == run["id"]).values(last_wall=utcnow()))
    before = _run(run["id"]).virtual_now
    runners = [SimulationRunner(), SimulationRunner(), SimulationRunner()]
    started = time.monotonic()

    def loop(runner):
        while time.monotonic() - started < 1.0:
            runner.tick_run(run["id"])
            time.sleep(0.01)

    with ThreadPoolExecutor(len(runners)) as pool:
        list(pool.map(loop, runners))
    elapsed = time.monotonic() - started
    progressed = (_run(run["id"]).virtual_now - before).total_seconds()
    assert 0 < progressed <= 60 * (elapsed + 0.2)  # три исполнителя не ускоряют часы
    assert _run(run["id"]).consecutive_tick_failures == 0


def test_simulator_process_entry_point_advances_run(as_user):
    """Отдельный процесс `python -m app.simulation.runner --once` продолжает прогон по состоянию из БД."""
    c = as_user("sergey")
    run = _start(c, speed=5000)
    with dbmod.session_factory().begin() as db:
        db.execute(
            update(SimulationRun).where(SimulationRun.id == run["id"]).values(last_wall=utcnow() - timedelta(seconds=1))
        )
    before = _run(run["id"])
    done = subprocess.run(
        [sys.executable, "-m", "app.simulation.runner", "--once"],
        cwd=BACKEND,
        env=dict(os.environ),
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    after = _run(run["id"])
    assert after.virtual_now > before.virtual_now and after.cursor > before.cursor


def test_worker_recovery_and_restart_share_failure_streak(as_user, monkeypatch):
    from app.simulation import runner as workers

    run_id = _start(as_user("sergey"), speed=1)["id"]
    first = SimulationRunner()
    monkeypatch.setattr(workers, "MAX_CONSECUTIVE_FAILURES", 3)

    def failed_advance(db, run, target):
        # Имитация ошибки после первой записи: незавершённый шаг не должен продвинуть часы.
        run.virtual_now = target
        db.flush()
        raise RuntimeError("сбой доставки")

    def fail(worker):
        with monkeypatch.context() as m:
            m.setattr(emulator, "advance", failed_advance)
            assert not worker.tick_run(run_id, _run(run_id).last_wall + timedelta(seconds=1))

    before = _run(run_id)
    fail(first)
    fail(first)
    assert _run(run_id).virtual_now == before.virtual_now
    assert SimulationRunner().tick_run(run_id, before.last_wall + timedelta(seconds=1))
    fail(first)
    assert _run(run_id).status == "running"
    fail(SimulationRunner())
    assert _run(run_id).status == "running"
    fail(SimulationRunner())
    assert _run(run_id).status == "failed"


def test_rejected_stream_event_rolls_back_facts_before_marking_run_failed(as_user, monkeypatch):
    from sqlalchemy import func

    from app.db.models.sources import RawRecord
    from app.sources.streaming import StreamError

    run_id = _start(as_user("sergey"), speed=600)["id"]
    before = _run(run_id)
    ingest = emulator._ingest

    def reject_after_write(db, run, batch):
        ingest(db, run, batch)
        assert db.scalar(select(func.count(RawRecord.id)).where(RawRecord.source_id == run.source_id)) > before.cursor
        raise StreamError(0, "conflict_existing_key")

    monkeypatch.setattr(emulator, "_ingest", reject_after_write)
    assert not SimulationRunner().tick_run(run_id, before.last_wall + timedelta(seconds=30))
    after = _run(run_id)
    assert after.status == "failed" and after.finished_at is not None
    assert "conflict_existing_key" in after.error
    assert (after.cursor, after.virtual_now, after.last_wall) == (before.cursor, before.virtual_now, before.last_wall)
    with dbmod.session_factory()() as db:
        assert (
            db.scalar(select(func.count(RawRecord.id)).where(RawRecord.source_id == after.source_id)) == before.cursor
        )
