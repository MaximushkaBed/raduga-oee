"""Отдельный процесс-исполнитель симуляции (ADR-0015): `python -m app.simulation.runner`.

Каждые TICK_SECONDS продвигает виртуальные часы прогонов в статусе running через emulator.tick.
Запускается из того же образа, что API, отдельным сервисом Compose; API часы не двигает, только
выполняет команды пользователя. Состояние часов хранится в БД, поэтому после рестарта процесса
прогон продолжается с того же места.

Параллельность: каждый прогон продвигается своей короткой транзакцией под FOR UPDATE SKIP LOCKED
(emulator.lock_run). Прогон, который сейчас меняет команда пользователя или другой процесс
симуляции, пропускается до следующего шага — двойного продвижения нет, а шаг считается от
last_wall, поэтому несколько процессов не ускоряют часы. Команда, наоборот, ждёт текущий шаг.
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import socket
import threading
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm.exc import StaleDataError

from app.db.models.simulation import SimulationRun
from app.db.session import session_factory
from app.db.types import utcnow
from app.observability import configure_logging, log_event
from app.simulation import emulator

COMPONENT = "simulator"
TICK_SECONDS = 0.25  # период шага исполнителя, с реального времени
MAX_CONSECUTIVE_FAILURES = 20  # ≈5 с ошибок подряд (20 × TICK_SECONDS) — прогон помечается failed

log = logging.getLogger("raduga.simulator")


class SimulationRunner:
    """Шаги часов для всех идущих прогонов; считает ошибки подряд, чтобы не крутить сломанный прогон вечно."""

    def step(self, wall_now: datetime | None = None) -> int:
        """Один проход по прогонам в статусе running; вернуть, сколько прогонов продвинуто."""
        with session_factory()() as db:
            running = db.scalars(
                select(SimulationRun.id).where(SimulationRun.status == "running").order_by(SimulationRun.created_at)
            ).all()
        # После возобновления план можно восстановить из версии сценария и seed.
        emulator.forget_events(set(running))
        return sum(self.tick_run(run_id, wall_now) for run_id in running)

    def tick_run(self, run_id: str, wall_now: datetime | None = None) -> bool:
        """Продвинуть один прогон отдельной транзакцией; False — прогон занят, не идёт или шаг не удался."""
        failure = None
        try:
            with session_factory().begin() as db:
                run = emulator.lock_run(db, run_id, skip_locked=True)
                if run is None or run.status != "running":
                    return False
                try:
                    emulator.tick(db, run, wall_now)
                except StaleDataError:
                    # Повторное чтение строки на следующем шаге разрешит конфликт версий.
                    raise
                except Exception as exc:  # noqa: BLE001 - изменения шага уже отменены до SAVEPOINT
                    failure = exc
                    run.consecutive_tick_failures += 1
                    if run.consecutive_tick_failures >= MAX_CONSECUTIVE_FAILURES:
                        run.status = "failed"
                        run.error = f"Прогон остановлен после повторяющихся ошибок: {type(exc).__name__}"
                        run.finished_at = utcnow()
        except StaleDataError:
            return False
        except Exception as exc:  # noqa: BLE001 - сбой транзакции одного прогона не блокирует остальные
            log_event(log, logging.ERROR, "simulation.transaction_failed", exc=exc, run_id=run_id)
            return False

        if failure is not None:
            log_event(
                log,
                logging.ERROR,
                "simulation.tick_failed",
                exc=failure,
                run_id=run_id,
                failures=run.consecutive_tick_failures,
            )
        if run.status == "failed":
            log_event(log, logging.ERROR, "simulation.run_failed", run_id=run_id)
        return failure is None and run.status != "failed"


def serve(stop: threading.Event, runner: SimulationRunner | None = None, period: float = TICK_SECONDS) -> None:
    """Цикл процесса: шаг каждые period секунд до сигнала остановки; ошибка прохода не завершает процесс."""
    runner = runner or SimulationRunner()
    while not stop.is_set():
        try:
            runner.step()
        except Exception as exc:  # noqa: BLE001 - например, БД временно недоступна; повтор на следующем шаге
            log_event(log, logging.ERROR, "worker.step_failed", exc=exc, component=COMPONENT)
        stop.wait(period)


def main(argv: list[str] | None = None) -> None:
    """Точка входа процесса: журнал JSON, обработка SIGTERM/SIGINT и цикл шагов."""
    parser = argparse.ArgumentParser(description="Исполнитель виртуальных часов симуляции")
    parser.add_argument("--once", action="store_true", help="один шаг всех идущих прогонов и выход")
    args = parser.parse_args(argv)
    configure_logging(service="raduga-oee-simulator", release=os.environ.get("RELEASE"))
    if args.once:
        SimulationRunner().step()
        return
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    owner = f"{socket.gethostname()}:{os.getpid()}"
    log_event(log, logging.INFO, "worker.started", component=COMPONENT, owner=owner)
    serve(stop)
    log_event(log, logging.INFO, "worker.stopped", component=COMPONENT, owner=owner)


if __name__ == "__main__":
    main()
