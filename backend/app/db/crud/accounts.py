"""Учётные записи, членства и приглашения в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models.accounts import AccessAudit, AuthSession, Invitation, Membership, Organization, RoleAssignment, User


def get_auth_session(db: Session, identifier: str) -> AuthSession | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(AuthSession, identifier)


def delete_session(db: Session, token_hash: str) -> None:
    """Завершает сессию по отпечатку токена, включая повторный выход."""
    db.execute(delete(AuthSession).where(AuthSession.token_hash == token_hash))


def get_organization(db: Session, identifier: str) -> Organization | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(Organization, identifier)


def memberships_for_org(db: Session, org_id: str) -> Sequence[Membership]:
    """Все членства организации для проверки назначений и управления участниками."""
    return db.scalars(select(Membership).where(Membership.organization_id == org_id)).all()


def other_membership_id(db: Session, user_id: str, org_id: str) -> str | None:
    """Проверяет, существует ли членство пользователя в другой организации."""
    return db.scalar(select(Membership.id).where(Membership.user_id == user_id, Membership.organization_id != org_id))


def membership_for_user(db: Session, user_id: str, org_id: str) -> Membership | None:
    """Ищет членство пользователя в конкретной организации независимо от статуса."""
    return db.scalar(select(Membership).where(Membership.user_id == user_id, Membership.organization_id == org_id))


def lock_organization_by_slug(db: Session, slug: str) -> Organization | None:
    """Блокирует организацию учебного переключателя во время проверки назначений."""
    return db.scalar(select(Organization).where(Organization.slug == slug).with_for_update(key_share=True))


def user_by_name(db: Session, username: str) -> User | None:
    """Ищет учётную запись по нормализованному логину."""
    return db.scalar(select(User).where(User.username == username))


def memberships_for_user(db: Session, user_id: str) -> Sequence[Membership]:
    """Все членства пользователя для проверки изоляции учебной учётной записи."""
    return db.scalars(select(Membership).where(Membership.user_id == user_id)).all()


def get_user(db: Session, identifier: str) -> User | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(User, identifier)


def org_by_slug(db: Session, slug: str) -> Organization | None:
    """Ищет организацию по её URL-идентификатору."""
    return db.scalar(select(Organization).where(Organization.slug == slug))


def lock_organization(db: Session, org_id: str) -> str | None:
    """Блокирует строку организации для изменения общего состояния её участников или прогонов."""
    return db.scalar(select(Organization.id).where(Organization.id == org_id).with_for_update(key_share=True))


def active_membership(db: Session, user_id: str, org_id: str) -> Membership | None:
    """Действующее членство для построения контекста запроса."""
    return db.scalar(
        select(Membership).where(
            Membership.user_id == user_id, Membership.organization_id == org_id, Membership.status == "active"
        )
    )


def active_org_memberships(db: Session, org_id: str) -> Sequence[Membership]:
    """Действующие членства организации для проверки числа владельцев."""
    return db.scalars(
        select(Membership).where(Membership.organization_id == org_id, Membership.status == "active")
    ).all()


def get_membership(db: Session, identifier: str) -> Membership | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(Membership, identifier)


def audit_for_member(db: Session, membership_id: str) -> Sequence[AccessAudit]:
    """Возвращает историю изменений участника, начиная с последнего действия."""
    return db.scalars(
        select(AccessAudit).where(AccessAudit.membership_id == membership_id).order_by(AccessAudit.created_at.desc())
    ).all()


def invitations_for_org(db: Session, org_id: str) -> Sequence[Invitation]:
    """Возвращает приглашения одной организации, новые сверху."""
    return db.scalars(
        select(Invitation).where(Invitation.organization_id == org_id).order_by(Invitation.created_at.desc())
    ).all()


def lock_invitation(db: Session, invitation_id: str, org_id: str) -> Invitation | None:
    """Блокирует приглашение указанной организации для отзыва."""
    return db.scalar(
        select(Invitation).where(Invitation.id == invitation_id, Invitation.organization_id == org_id).with_for_update()
    )


def claim_invitation(db: Session, invitation_id: str, now: datetime, user_id: str) -> bool:
    """Закрепляет действующее приглашение за пользователем. Конкурирующий повтор возвращает False."""
    return (
        db.execute(
            update(Invitation)
            .where(Invitation.id == invitation_id, Invitation.accepted_at.is_(None), Invitation.revoked_at.is_(None))
            .values(accepted_at=now, accepted_by=user_id)
        ).rowcount
        == 1
    )


def active_memberships_for_user(db: Session, user_id: str) -> Sequence[Membership]:
    """Действующие членства, доступные при выборе организации."""
    return db.scalars(select(Membership).where(Membership.user_id == user_id, Membership.status == "active")).all()


def invitation_by_token(db: Session, token_hash: str, *, for_update: bool) -> Invitation | None:
    """Ищет приглашение по отпечатку токена и блокирует его при принятии."""
    query = select(Invitation).where(Invitation.token_hash == token_hash)
    return db.scalar(query.with_for_update() if for_update else query)


def register_user(db: Session, username: str, display_name: str, password_hash: str) -> User | None:
    """Резервирует логин и создаёт аккаунт атомарно. None означает только конфликт по имени пользователя."""
    stmt = insert(User).values(username=username, display_name=display_name, password_hash=password_hash)
    return db.scalar(stmt.on_conflict_do_nothing(index_elements=[User.username]).returning(User))


def create_auth_session(db: Session, *, token_hash: str, user_id: str, expires_at: datetime) -> AuthSession:
    """Сохраняет отпечаток токена и срок действия сессии."""
    row = AuthSession(
        token_hash=token_hash,
        user_id=user_id,
        expires_at=expires_at,
    )
    db.add(row)
    return row


def create_access_audit(
    db: Session,
    *,
    organization_id: str,
    actor_user_id: str | None,
    membership_id: str | None,
    action: str,
    before: dict | list | None = None,
    after: dict | list | None,
    invitation_id: str | None = None,
) -> AccessAudit:
    """Добавляет запись аудита в транзакцию изменения доступа."""
    row = AccessAudit(
        organization_id=organization_id,
        actor_user_id=actor_user_id,
        membership_id=membership_id,
        action=action,
        before=before,
        after=after,
        invitation_id=invitation_id,
    )
    db.add(row)
    return row


def create_membership(db: Session, *, user_id: str, organization_id: str, status: str, revision: int) -> Membership:
    """Создаёт членство с начальной ревизией назначений."""
    row = Membership(
        user_id=user_id,
        organization_id=organization_id,
        status=status,
        revision=revision,
    )
    db.add(row)
    return row


def create_invitation(
    db: Session,
    *,
    organization_id: str,
    token_hash: str,
    label: str | None,
    assignments: list,
    created_by: str,
    expires_at: datetime,
) -> Invitation:
    """Сохраняет приглашение с отпечатком токена и сроком действия."""
    row = Invitation(
        organization_id=organization_id,
        token_hash=token_hash,
        label=label,
        assignments=assignments,
        created_by=created_by,
        expires_at=expires_at,
    )
    db.add(row)
    return row


def create_user(db: Session, *, username: str, display_name: str, email: str | None, password_hash: str) -> User:
    """Добавляет учебную учётную запись с подготовленным хешем пароля."""
    row = User(
        username=username,
        display_name=display_name,
        email=email,
        password_hash=password_hash,
    )
    db.add(row)
    return row


def create_role_assignment(
    db: Session, *, membership_id: str, role: str, scope_type: str, scope_ids: list
) -> RoleAssignment:
    """Закрепляет роль с областью за членством."""
    row = RoleAssignment(
        membership_id=membership_id,
        role=role,
        scope_type=scope_type,
        scope_ids=scope_ids,
    )
    db.add(row)
    return row
