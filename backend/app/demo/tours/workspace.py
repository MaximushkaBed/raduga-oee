"""Учебная организация с недоступной для входа учёткой мастера и исходными файлами выбранной смены."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.demo import DemoSession
from app.db.models.equipment import Area, Machine
from app.db.models.shifts import StopEvent
from app.db.models.sources import DataSource, RawRecord
from app.demo.tours import datasets
from app.sources import ingestion


def provision(db: Session, session_id: str, author: str, dataset: datasets.Dataset) -> tuple[str, str, str]:
    """Подготовить копию в транзакции вызывающего кода, включая оба шага штатного импорта."""
    org = Organization(slug=f"tour-{session_id}", title=f"Учебная копия {dataset.tour.upper()}")
    actor = User(username=f"tour-{session_id}", display_name=author, password_hash="tour-local", is_active=False)
    db.add_all([org, actor])
    db.flush()
    area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
    member = Membership(organization_id=org.id, user_id=actor.id)
    source = DataSource(
        organization_id=org.id, slug=dataset.tour, title=f"Учебная копия {dataset.tour.upper()}", kind="import"
    )
    db.add_all([area, member, source])
    db.flush()
    db.add_all(
        [
            Machine(
                organization_id=org.id,
                area_id=area.id,
                external_id=dataset.machine,
                title=dataset.machine.replace("TPA", "ТПА"),
            ),
            RoleAssignment(membership_id=member.id, role="master", scope_type="machine", scope_ids=[dataset.machine]),
        ]
    )
    db.flush()
    files = datasets.files(dataset)
    # Внешняя транзакция владеет всей копией. Штатные commit предпросмотра и приёма завершают
    # только savepoint на том же соединении, поэтому сбой не оставляет бесхозного tenant.
    with Session(bind=db.connection(), join_transaction_mode="create_savepoint", expire_on_commit=False) as importing:
        batch = ingestion.create_preview(importing, org, source, files, actor.id)
        if not batch.report["can_commit"] or batch.checksum != dataset.checksum:
            raise datasets.DatasetUnavailable("Учебный набор не прошёл проверку.")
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
    """Карточка показывает целевую остановку версии сценария в личной копии."""
    return db.scalars(
        select(StopEvent).where(
            StopEvent.organization_id == tour.workspace_id,
            StopEvent.source_id == tour.source_id,
            StopEvent.state_record_id == datasets.BY_VERSION[tour.dataset_version].event_record,
        )
    ).one()


def signal_gap(db: Session, tour: DemoSession) -> RawRecord:
    """Единственная исходная строка потери связи в личной копии версии advanced/S10-v1."""
    return db.scalars(
        select(RawRecord).where(
            RawRecord.organization_id == tour.workspace_id,
            RawRecord.source_id == tour.source_id,
            RawRecord.schema == "states",
            RawRecord.record_key == "TPA-02|S10|S10-G",
        )
    ).one()
