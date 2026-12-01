"""Личные учебные сессии в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import delete, func, select, text
from sqlalchemy.orm import Session

from app.db.crud import accounts as accounts_crud
from app.db.crud import sources as sources_crud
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
from app.db.types import utcnow


def lock_owner(db: Session, owner: str) -> None:
    """Сериализует запуск учебных сессий одного владельца до конца транзакции."""
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:owner, 0))"), {"owner": owner})


def lock_guest_capacity(db: Session) -> None:
    """Сериализует проверку квоты гостевых сессий и создание новой копии."""
    db.execute(text("SELECT pg_advisory_xact_lock(514702, 1)"))


def active_guest_count(db: Session) -> int:
    """Число действующих гостевых сессий для квоты стенда."""
    return db.scalar(
        select(func.count())
        .select_from(DemoSession)
        .where(DemoSession.origin_slug.is_(None), DemoSession.expires_at > utcnow())
    )


def active_session_id(db: Session, owner: str) -> str | None:
    """Ищет действующую сессию владельца по его отпечатку."""
    return db.scalar(
        select(DemoSession.id).where(DemoSession.owner_hash == owner, DemoSession.expires_at > utcnow()).limit(1)
    )


def training_stop(db: Session, organization_id: str, source_id: str, record_id: str) -> StopEvent:
    """Возвращает единственную целевую остановку личной учебной копии."""
    return db.scalars(
        select(StopEvent).where(
            StopEvent.organization_id == organization_id,
            StopEvent.source_id == source_id,
            StopEvent.state_record_id == record_id,
        )
    ).one()


def gap_record(db: Session, organization_id: str, source_id: str) -> RawRecord:
    """Возвращает исходную запись потери связи учебной смены S10."""
    return db.scalars(
        select(RawRecord).where(
            RawRecord.organization_id == organization_id,
            RawRecord.source_id == source_id,
            RawRecord.schema == "states",
            RawRecord.record_key == "TPA-02|S10|S10-G",
        )
    ).one()


def purge_workspace(db: Session, tour: DemoSession) -> None:
    """Удалить только проверенную копию. Неизвестную зависимость остановит внешний ключ в той же транзакции."""
    org = accounts_crud.get_organization(db, tour.workspace_id)
    source = sources_crud.get_data_source(db, tour.source_id)
    member = accounts_crud.get_membership(db, tour.membership_id)
    actor = accounts_crud.get_user(db, member.user_id)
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
    machine = db.scalars(select(Machine).where(Machine.organization_id == org.id)).one()
    db.execute(delete(Machine).where(Machine.id == machine.id))
    db.execute(delete(Area).where(Area.id == machine.area_id, Area.organization_id == org.id))
    db.execute(delete(DataSource).where(DataSource.id == source.id))
    db.execute(delete(Organization).where(Organization.id == org.id))
    db.execute(delete(User).where(User.id == actor.id))


def active_tour_for_update(db: Session, owner: str, dataset_version: str) -> DemoSession | None:
    """Блокирует действующую сессию владельца с выбранной версией учебных данных."""
    return db.scalar(
        select(DemoSession)
        .where(
            DemoSession.owner_hash == owner,
            DemoSession.dataset_version == dataset_version,
            DemoSession.expires_at > utcnow(),
        )
        .with_for_update()
    )


def get_tour(db: Session, sid: str, *, for_update: bool) -> DemoSession | None:
    """Читает свежие данные учебной сессии, при изменении ждёт конкурирующую команду."""
    stmt = select(DemoSession).where(DemoSession.id == sid)
    if for_update:
        stmt = stmt.with_for_update()
    return db.scalar(stmt.execution_options(populate_existing=True))


def expired_for_cleanup(db: Session, limit: int) -> Sequence[DemoSession]:
    """Выбирает просроченные сессии для удаления, пропуская занятые другим исполнителем."""
    return db.scalars(
        select(DemoSession)
        .where(DemoSession.expires_at <= utcnow())
        .order_by(DemoSession.expires_at)
        .limit(limit)
        .with_for_update(skip_locked=True)
    ).all()


def create_workspace(
    db: Session, session_id: str, author: str, tour: str, machine: str
) -> tuple[Organization, User, Membership, DataSource]:
    """Создаёт изолированную организацию с одним станком, сотрудником и источником учебной сессии."""
    org = Organization(slug=f"tour-{session_id}", title=f"Учебная копия {tour.upper()}")
    actor = User(username=f"tour-{session_id}", display_name=author, password_hash="tour-local", is_active=False)
    db.add_all([org, actor])
    db.flush()
    area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
    member = Membership(organization_id=org.id, user_id=actor.id)
    source = DataSource(organization_id=org.id, slug=tour, title=f"Учебная копия {tour.upper()}", kind="import")
    db.add_all([area, member, source])
    db.flush()
    db.add_all(
        [
            Machine(
                organization_id=org.id,
                area_id=area.id,
                external_id=machine,
                title=machine.replace("TPA", "ТПА"),
            ),
            RoleAssignment(membership_id=member.id, role="master", scope_type="machine", scope_ids=[machine]),
        ]
    )
    db.flush()
    return org, actor, member, source


def create_tour(
    db: Session,
    *,
    session_id: str,
    owner_hash: str,
    origin_slug: str | None,
    return_shift_id: str | None,
    workspace_id: str,
    source_id: str,
    membership_id: str,
    dataset_version: str,
    expires_at: datetime,
    replaces_id: str | None,
) -> DemoSession:
    """Связывает владельца учебной сессии с его копией данных после проверки областей доступа."""
    tour = DemoSession(
        id=session_id,
        owner_hash=owner_hash,
        origin_slug=origin_slug,
        return_shift_id=return_shift_id,
        workspace_id=workspace_id,
        source_id=source_id,
        membership_id=membership_id,
        dataset_version=dataset_version,
        expires_at=expires_at,
        replaces_id=replaces_id,
    )
    db.add(tour)
    db.flush()
    return tour


def get_or_create_seed_record(db, model, defaults=None, **where):
    """Находит объект по where или создаёт его с defaults; на этом держится повторяемость seed."""
    obj = db.scalar(select(model).filter_by(**where))
    if obj is None:
        obj = model(**where, **(defaults or {}))
        db.add(obj)
        db.flush()
    return obj
