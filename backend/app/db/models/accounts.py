"""Организации, пользователи, сессии и назначения ролей."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON,
    Boolean,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, new_id
from app.db.types import UTCDateTime, utcnow


class User(Base):
    """Личная учётная запись человека; одна на все организации, где он участник."""

    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    username: Mapped[str] = mapped_column(String(64), unique=True)  # хранится в нижнем регистре
    display_name: Mapped[str] = mapped_column(String(128))
    email: Mapped[str | None] = mapped_column(String(256))
    password_hash: Mapped[str] = mapped_column(String(256))  # pbkdf2_sha256$итерации$соль$хеш
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)  # False — вход запрещён везде
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Organization(Base):
    """Компания-арендатор: граница видимости всех данных."""

    __tablename__ = "organizations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(64), unique=True)  # в URL API: /organizations/{slug}
    title: Mapped[str] = mapped_column(String(128))


class Membership(Base):
    """Членство пользователя в организации; неактивное членство равносильно отсутствию (404)."""

    __tablename__ = "memberships"
    __table_args__ = (
        UniqueConstraint("user_id", "organization_id"),
        # цель ссылки аудита доступа: запись аудита и членство из одной организации
        UniqueConstraint("organization_id", "id", name="uq_memberships_organization_id_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    status: Mapped[str] = mapped_column(String(16), default="active")  # active / disabled
    revision: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0"
    )  # версия назначений для expected_revision
    created_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=utcnow, nullable=True)
    # selectin: назначения нужны почти при каждой проверке прав, грузим их одним дополнительным запросом
    assignments: Mapped[list[RoleAssignment]] = relationship(
        back_populates="membership", lazy="selectin", cascade="all, delete-orphan"
    )


class RoleAssignment(Base):
    """Назначение роли участнику с областью: вся организация, участки или отдельные станки."""

    __tablename__ = "role_assignments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    membership_id: Mapped[str] = mapped_column(ForeignKey("memberships.id"))
    role: Mapped[str] = mapped_column(String(32))  # ключ роли из permissions.json
    scope_type: Mapped[str] = mapped_column(String(16))  # organization / area / machine
    scope_ids: Mapped[list] = mapped_column(JSON, default=list)  # slug участка или external_id станка
    membership: Mapped[Membership] = relationship(back_populates="assignments")


class AuthSession(Base):
    """Сессия входа. Ключ — SHA-256 токена из cookie: утечка таблицы не даёт рабочих токенов."""

    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


class Invitation(Base):
    """Одноразовая ссылка с ограниченным сроком; хранится только хеш токена."""

    __tablename__ = "invitations"
    __table_args__ = (UniqueConstraint("organization_id", "id", name="uq_invitations_organization_id_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    label: Mapped[str | None] = mapped_column(String(128))
    assignments: Mapped[list] = mapped_column(JSON)  # назначения, которые получит принявший
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    accepted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    accepted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class AccessAudit(Base):
    """История административных изменений доступа без содержимого производственных записей."""

    __tablename__ = "access_audit"
    __table_args__ = (
        # обе ссылки необязательны: запись касается либо участника, либо приглашения
        ForeignKeyConstraint(
            ["organization_id", "membership_id"],
            ["memberships.organization_id", "memberships.id"],
            name="fk_access_audit_memberships_scope",
        ),
        ForeignKeyConstraint(
            ["organization_id", "invitation_id"],
            ["invitations.organization_id", "invitations.id"],
            name="fk_access_audit_invitations_scope",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    actor_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))  # кто сделал изменение
    membership_id: Mapped[str | None] = mapped_column(ForeignKey("memberships.id"))
    invitation_id: Mapped[str | None] = mapped_column(ForeignKey("invitations.id"))
    action: Mapped[str] = mapped_column(String(32))  # assignments_changed, member_disabled, invitation_created, …
    before: Mapped[dict | list | None] = mapped_column(JSON)
    after: Mapped[dict | list | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
