"""Отдельный процесс-исполнитель оценок причины остановки (ADR-0015): `python -m app.investigations.worker`.

Запускается из того же образа, что API, но отдельным сервисом Compose: API только ставит оценку в
очередь (202, status=running), а модель вызывает этот процесс. Очередь, аренда, ограничение
повторов и защита от запоздалого владельца — в app.investigations.assessments; здесь только цикл
опроса, корректная остановка по SIGTERM и журнал. Процессов можно запустить сколько угодно:
SKIP LOCKED раздаёт им разные задания, а упавший освобождает своё по истечении аренды.
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import socket
import threading

from app.investigations.assessments import process_next_assessment
from app.observability import configure_logging, log_event

COMPONENT = "assessment-worker"
log = logging.getLogger("raduga.worker")


def run_pending(limit: int = 100) -> int:
    """Выполнить готовые задания очереди, пока они есть (не больше limit); вернуть число попыток.

    Синхронный шаг для тестов и разового запуска `--once`: та же операция, что в цикле процесса.
    Задания с выдержкой перед повтором ещё не готовы и остаются в очереди.
    """
    done = 0
    while done < limit and process_next_assessment() is not None:
        done += 1
    return done


def serve(stop: threading.Event, poll_seconds: float) -> None:
    """Цикл исполнителя: пустая очередь — ждать poll_seconds; ошибка БД — записать и продолжить.

    Текущая попытка доводится до конца и после сигнала остановки: обрывать вызов модели незачем,
    а при SIGKILL задание вернётся в очередь по истечении аренды.
    """
    while not stop.is_set():
        try:
            busy = process_next_assessment() is not None
        except Exception as exc:  # noqa: BLE001 - недоступная БД не должна завершать процесс; повтор после паузы
            # тип и стек без текста исключения (в нём может быть SQL с параметрами)
            log_event(log, logging.ERROR, "worker.step_failed", exc=exc, component=COMPONENT)
            busy = False
        if not busy:
            stop.wait(poll_seconds)


def main(argv: list[str] | None = None) -> None:
    """Точка входа процесса: журнал JSON, обработка SIGTERM/SIGINT, цикл или один проход."""
    parser = argparse.ArgumentParser(description="Исполнитель оценок причины остановки")
    parser.add_argument("--once", action="store_true", help="выполнить готовые задания и выйти")
    parser.add_argument(
        "--poll-seconds",
        type=float,
        default=float(os.environ.get("ASSESSMENT_POLL_SECONDS") or "1"),
        help="пауза опроса пустой очереди, с",
    )
    args = parser.parse_args(argv)
    configure_logging(service="raduga-oee-assessment-worker", release=os.environ.get("RELEASE"))
    owner = f"{socket.gethostname()}:{os.getpid()}"
    if args.once:
        run_pending()
        return
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    log_event(log, logging.INFO, "worker.started", component=COMPONENT, owner=owner)
    serve(stop, args.poll_seconds)
    log_event(log, logging.INFO, "worker.stopped", component=COMPONENT, owner=owner)


if __name__ == "__main__":
    main()
