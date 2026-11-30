"""Участки и станки организации в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models.equipment import Area, Machine


def areas_for_org(db: Session, org_id: str) -> Sequence[Area]:
    """Участки одной организации для вычисления областей доступа."""
    return db.scalars(select(Area).where(Area.organization_id == org_id)).all()


def machines_for_org(db: Session, org_id: str) -> Sequence[Machine]:
    """Станки одной организации для проверки области и приёма производственных записей."""
    return db.scalars(select(Machine).where(Machine.organization_id == org_id)).all()


def machines_for_area(db: Session, area_id: str) -> Sequence[Machine]:
    """Станки участка для дерева доступного оборудования."""
    return db.scalars(select(Machine).where(Machine.area_id == area_id)).all()


def machine_by_external_id(db: Session, org_id: str, machine_ext: str) -> Machine | None:
    """Ищет станок по его обозначению внутри организации."""
    return db.scalar(select(Machine).where(Machine.organization_id == org_id, Machine.external_id == machine_ext))


def area_by_slug(db: Session, org_id: str, slug: str) -> Area | None:
    """Участок по его обозначению внутри организации."""
    return db.scalar(select(Area).where(Area.organization_id == org_id, Area.slug == slug))
