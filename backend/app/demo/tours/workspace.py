"""Учебная организация с недоступной для входа учёткой мастера и исходными файлами S01."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context
from app.core.config import PARTICIPANT_DIR
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.demo import DemoSession
from app.db.models.equipment import Area, Machine
from app.db.models.shifts import StopEvent
from app.db.models.sources import DataSource
from app.sources import ingestion

# Исходные байты версии из spec/data/participant/basic/S01 закреплены в Git, включая BOM и CRLF.
DATASET_VERSION = "basic/S01-v1"
BATCH_CHECKSUM = "7e6fafdb4b0ec7a8714abd8530450580015b72a144ae1b15bf6ba6fa911c8df4"


class DatasetUnavailable(Exception):
    """Комплект релиза не соответствует версии учебного разбора."""


def provision(db: Session, session_id: str, author: str) -> tuple[str, str, str]:
    """Подготовить копию в транзакции вызывающего кода, включая оба шага штатного импорта."""
    org = Organization(slug=f"tour-{session_id}", title="Учебная копия S01")
    actor = User(username=f"tour-{session_id}", display_name=author, password_hash="tour-local", is_active=False)
    db.add_all([org, actor])
    db.flush()
    area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
    member = Membership(organization_id=org.id, user_id=actor.id)
    source = DataSource(organization_id=org.id, slug="s01", title="Учебная копия S01", kind="import")
    db.add_all([area, member, source])
    db.flush()
    db.add_all(
        [
            Machine(organization_id=org.id, area_id=area.id, external_id="TPA-01", title="ТПА-01"),
            RoleAssignment(membership_id=member.id, role="master", scope_type="machine", scope_ids=["TPA-01"]),
        ]
    )
    db.flush()
    folder = PARTICIPANT_DIR / "basic" / "S01"
    files = [
        (name, (folder / name).read_bytes())
        for name in (
            "shifts.csv",
            "states.csv",
            "cycles.csv",
            "messages.csv",
            "notes.csv",
            "quality.csv",
            "planned_breaks.csv",
        )
    ]
    # Внешняя транзакция владеет всей копией. Штатные commit предпросмотра и приёма завершают
    # только savepoint на том же соединении, поэтому сбой не оставляет бесхозного tenant.
    with Session(bind=db.connection(), join_transaction_mode="create_savepoint", expire_on_commit=False) as importing:
        batch = ingestion.create_preview(importing, org, source, files, actor.id)
        if not batch.report["can_commit"] or batch.checksum != BATCH_CHECKSUM:
            raise DatasetUnavailable("Учебный набор S01 не прошёл проверку.")
        ingestion.commit_batch(importing, org, source, batch)
    source.kind = "demo"
    db.flush()
    return org.id, source.id, member.id


def local_context(db: Session, tour: DemoSession) -> OrgContext:
    """Внутреннее членство используется только после проверки владельца демосессии."""
    org = db.get(Organization, tour.workspace_id)
    member = db.get(Membership, tour.membership_id)
    return org_context(org.slug, db.get(User, member.user_id), db)


def target(db: Session, tour: DemoSession) -> StopEvent:
    """Оба свидетельства и решение относятся к D0 собственной учебной смены."""
    return db.scalars(
        select(StopEvent).where(
            StopEvent.organization_id == tour.workspace_id,
            StopEvent.source_id == tour.source_id,
            StopEvent.state_record_id == "S01-D0",
        )
    ).one()
