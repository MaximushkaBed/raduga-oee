"""Зависимости API для проверки текущей сессии и доступа к организации и станкам."""

from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.accounts.auth import COOKIE, Grant, OrgContext, token_digest
from app.accounts.demo_accounts import is_role_switch_account, session_access_matches
from app.db.crud import accounts as accounts_crud
from app.db.crud import equipment as equipment_crud
from app.db.models.accounts import User
from app.db.session import get_db
from app.db.types import utcnow


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    """Зависимость FastAPI: пользователь по cookie сессии.

    401 unauthenticated — нет cookie или учётка отключена; 401 session_expired — сессия неизвестна или истекла.
    """
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Войдите в систему."})
    session = accounts_crud.get_auth_session(db, token_digest(token))
    if session is None or session.expires_at < utcnow():
        raise HTTPException(401, {"code": "session_expired", "message": "Сессия истекла. Войдите снова."})
    user = accounts_crud.get_user(db, session.user_id)
    if user is None or not user.is_active:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Учётная запись недоступна."})
    if is_role_switch_account(user) and not session_access_matches(db, user):
        raise HTTPException(401, {"code": "session_expired", "message": "Учебная сессия недоступна."})
    return user


def org_context(org_slug: str, user: User = Depends(current_user), db: Session = Depends(get_db)) -> OrgContext:
    """Зависимость FastAPI: OrgContext для организации из пути запроса.

    Нет организации или нет активного членства в ней — одинаковый 404, чтобы не раскрывать её существование.
    """
    org = accounts_crud.org_by_slug(db, org_slug)
    membership = None
    if org is not None:
        membership = accounts_crud.active_membership(db, user.id, org.id)
    if org is None or membership is None:
        raise HTTPException(404, {"code": "not_found", "message": "Организация не найдена."})
    areas = {a.id: a.slug for a in equipment_crud.areas_for_org(db, org.id)}
    machine_area = {mc.external_id: areas[mc.area_id] for mc in equipment_crud.machines_for_org(db, org.id)}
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
    accounts_crud.lock_organization(db, ctx.org.id)
    return refresh_org_context(request, db, org_slug)
