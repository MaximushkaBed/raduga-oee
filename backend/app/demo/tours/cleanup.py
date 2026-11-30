"""Очистка истёкших копий учебных смен. Запускается командой python -m app.demo.tours.cleanup."""

import logging

from sqlalchemy.orm import Session

from app.db.crud import demo as demo_crud
from app.db.crud.demo import purge_workspace as _purge
from app.db.session import session_factory
from app.observability import configure_logging, log_event

log = logging.getLogger(__name__)


def purge_expired(db: Session, limit: int = 50) -> list[str]:
    """Захватить ограниченную порцию просроченных сессий, пропуская занятые строки. Commit выполняет вызывающий."""
    expired = demo_crud.expired_for_cleanup(db, limit)
    ids = [s.id for s in expired]
    for tour in expired:
        _purge(db, tour)
    return ids


def main() -> None:
    """Обработать имеющиеся порции и освободить блокировки между ними."""
    configure_logging(service="raduga-tour-cleanup", release=None)
    total = 0
    while True:
        with session_factory().begin() as db:
            ids = purge_expired(db)
        for sid in ids:
            log_event(log, logging.INFO, "tour.purged", session_id=sid)
        total += len(ids)
        if not ids:
            break
    print(f"Удалено истёкших учебных копий: {total}.")


if __name__ == "__main__":
    main()
