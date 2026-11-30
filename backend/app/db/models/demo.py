"""Владение личной учебной копией, срок доступа и пройденные шаги."""

from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, ForeignKeyConstraint, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_id
from app.db.types import UTCDateTime


class DemoSession(Base):
    """Одна копия в отдельной организации. Источник и учебное членство принадлежат этой же организации."""

    __tablename__ = "demo_sessions"
    __table_args__ = (
        ForeignKeyConstraint(["workspace_id", "source_id"], ["data_sources.organization_id", "data_sources.id"]),
        ForeignKeyConstraint(["workspace_id", "membership_id"], ["memberships.organization_id", "memberships.id"]),
        CheckConstraint("completed_steps BETWEEN 0 AND 4", name="ck_demo_sessions_progress"),
        CheckConstraint("return_shift_id IS NULL OR origin_slug IS NOT NULL", name="ck_demo_sessions_origin"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    owner_hash: Mapped[str] = mapped_column(String(64), index=True)
    origin_slug: Mapped[str | None] = mapped_column(ForeignKey("organizations.slug"))
    return_shift_id: Mapped[str | None] = mapped_column(String(36))
    workspace_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"), unique=True)
    source_id: Mapped[str] = mapped_column(String(36))
    membership_id: Mapped[str] = mapped_column(String(36))
    dataset_version: Mapped[str] = mapped_column(String(40))
    completed_steps: Mapped[int] = mapped_column(Integer, default=0)
    replaces_id: Mapped[str | None] = mapped_column(String(36))
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
