"""Очистка истёкших копий S01. Запускается командой python -m app.demo.tours.cleanup."""

import logging

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.demo import DemoSession
from app.db.models.equipment import Area, Machine
from app.db.models.investigations import MasterDecision, MasterNote
from app.db.models.shifts import (
    ControllerMessage,
    Cycle,
    PlannedBreak,
    QualitySummary,
    Shift,
    StateObservation,
    StopEvent,
)
from app.db.models.sources import DataSource, ImportBatch, RawRecord, SourceFile
from app.db.session import session_factory
from app.db.types import utcnow
from app.observability import configure_logging, log_event

log = logging.getLogger(__name__)


def _purge(db: Session, tour: DemoSession) -> None:
    """Удалить только проверенную копию. Неизвестную зависимость остановит внешний ключ в той же транзакции."""
    org = db.get(Organization, tour.workspace_id)
    source = db.get(DataSource, tour.source_id)
    member = db.get(Membership, tour.membership_id)
    actor = db.get(User, member.user_id)
    if (
        source.kind != "demo"
        or source.organization_id != org.id
        or member.organization_id != org.id
        or org.slug != f"tour-{tour.id}"
        or actor.username != org.slug
        or actor.is_active
    ):
        raise RuntimeError("Не подтверждено владение учебной копией.")
    shifts = select(Shift.id).where(Shift.source_id == source.id, Shift.organization_id == org.id)
    events = select(StopEvent.id).where(StopEvent.shift_id.in_(shifts))
    batches = select(ImportBatch.id).where(ImportBatch.source_id == source.id)
    db.delete(tour)
    db.flush()
    db.execute(delete(MasterDecision).where(MasterDecision.event_id.in_(events)))
    for table in (StopEvent, StateObservation, MasterNote, ControllerMessage, Cycle, QualitySummary, PlannedBreak):
        db.execute(delete(table).where(table.shift_id.in_(shifts)))
    db.execute(delete(Shift).where(Shift.source_id == source.id))
    db.execute(delete(RawRecord).where(RawRecord.source_id == source.id))
    db.execute(delete(SourceFile).where(SourceFile.batch_id.in_(batches)))
    db.execute(delete(ImportBatch).where(ImportBatch.source_id == source.id))
    db.execute(delete(RoleAssignment).where(RoleAssignment.membership_id == member.id))
    db.execute(delete(Membership).where(Membership.id == member.id))
    machine = db.scalars(
        select(Machine).where(Machine.organization_id == org.id, Machine.external_id == "TPA-01")
    ).one()
    db.execute(delete(Machine).where(Machine.id == machine.id))
    db.execute(delete(Area).where(Area.id == machine.area_id, Area.organization_id == org.id))
    db.execute(delete(DataSource).where(DataSource.id == source.id))
    db.execute(delete(Organization).where(Organization.id == org.id))
    db.execute(delete(User).where(User.id == actor.id))


def purge_expired(db: Session, limit: int = 50) -> list[str]:
    """Захватить ограниченную порцию просроченных сессий, пропуская занятые строки. Commit выполняет вызывающий."""
    expired = db.scalars(
        select(DemoSession)
        .where(DemoSession.expires_at <= utcnow())
        .order_by(DemoSession.expires_at)
        .limit(limit)
        .with_for_update(skip_locked=True)
    ).all()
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
