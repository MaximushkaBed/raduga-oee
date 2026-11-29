"""Зависимости API для проверки текущей сессии и доступа к организации и станкам."""

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import COOKIE, Grant, OrgContext, token_digest
from app.accounts.demo_accounts import is_role_switch_account, session_access_matches
from app.db.models.accounts import AuthSession, Membership, Organization, User
from app.db.models.equipment import Area, Machine
from app.db.session import get_db
from app.db.types import utcnow


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    """Зависимость FastAPI: пользователь по cookie сессии.

    401 unauthenticated — нет cookie или учётка отключена; 401 session_expired — сессия неизвестна или истекла.
    """
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Войдите в систему."})
    session = db.get(AuthSession, token_digest(token))
    if session is None or session.expires_at < utcnow():
        raise HTTPException(401, {"code": "session_expired", "message": "Сессия истекла. Войдите снова."})
    user = db.get(User, session.user_id)
    if user is None or not user.is_active:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Учётная запись недоступна."})
    if is_role_switch_account(user) and not session_access_matches(db, user):
        raise HTTPException(401, {"code": "session_expired", "message": "Учебная сессия недоступна."})
    return user


def org_context(org_slug: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> OrgContext:
    """Зависимость FastAPI: OrgContext для организации из пути запроса.

    Нет организации или нет активного членства в ней — одинаковый 404, чтобы не раскрывать её существование.
    """
    org = db.scalar(select(Organization).where(Organization.slug == org_slug))
    membership = None
    if org is not None:
        membership = db.scalar(
            select(Membership).where(
                Membership.user_id == user.id, Membership.organization_id == org.id, Membership.status == "active"
            )
        )
    if org is None or membership is None:
        raise HTTPException(404, {"code": "not_found", "message": "Организация не найдена."})
    areas = {a.id: a.slug for a in db.scalars(select(Area).where(Area.organization_id == org.id))}
    machine_area = {
        mc.external_id: areas[mc.area_id] for mc in db.scalars(select(Machine).where(Machine.organization_id == org.id))
    }
    grants = [Grant(a.role, a.scope_type, list(a.scope_ids or [])) for a in membership.assignments]
    return OrgContext(user=user, org=org, grants=grants, machine_area=machine_area)


def refresh_org_context(request: Request, db: Session, org_slug: str) -> OrgContext:
    """После ожидания блокировки заново проверяет cookie, членство и область прав по текущим записям БД."""
    db.expire_all()
    return org_context(org_slug, current_user(request, db), db)


def access_management_context(
    org_slug: str, request: Request, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
) -> OrgContext:
    """Изменения доступа одной организации проходят по очереди, с повторной проверкой прав автора."""
    # Два владельца могут одновременно снимать права у разных участников. Блокировка участника
    # защитила бы его ревизию, но не общее требование оставить хотя бы одного активного владельца.
    # FOR NO KEY UPDATE совместим с проверкой внешних ключей при принятии приглашения.
    db.scalar(select(Organization.id).where(Organization.id == ctx.org.id).with_for_update(key_share=True))
    return refresh_org_context(request, db, org_slug)
