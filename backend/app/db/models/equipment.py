"""Справочник производственных участков и станков."""

from __future__ import annotations

from sqlalchemy import (
    ForeignKey,
    ForeignKeyConstraint,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_id


class Area(Base):
    """Производственный участок организации — область для назначений ролей уровня «участок»."""

    __tablename__ = "areas"
    __table_args__ = (
        UniqueConstraint("organization_id", "slug"),
        # цель ссылки станка: участок обязан быть той же организации
        UniqueConstraint("organization_id", "id", name="uq_areas_organization_id_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))


class Machine(Base):
    """Станок (термопластавтомат); принадлежит участку. Права проверяются именно по станку."""

    __tablename__ = "machines"
    __table_args__ = (
        UniqueConstraint("organization_id", "external_id"),
        UniqueConstraint("organization_id", "id", name="uq_machines_organization_id_id"),
        ForeignKeyConstraint(
            ["organization_id", "area_id"],
            ["areas.organization_id", "areas.id"],
            name="fk_machines_areas_scope",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    area_id: Mapped[str] = mapped_column(ForeignKey("areas.id"))
    external_id: Mapped[str] = mapped_column(String(64))  # обозначение в данных станка, например TPA-01
    title: Mapped[str] = mapped_column(String(128))
