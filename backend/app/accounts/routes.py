"""Маршруты доступа: вход и выход, профиль, возможности интерфейса, участники и приглашения.

Правила назначения ролей, блокировки и приглашений — в app/members.py (экран 17); здесь только транспорт.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts import members
from app.accounts.auth import (
    COOKIE,
    OrgContext,
    create_session,
    current_user,
    drop_session,
    org_context,
    role_titles,
    verify_password,
)
from app.api import API_PREFIX
from app.core import timezone
from app.core.config import get_settings
from app.db.models.accounts import Membership, Organization, User
from app.db.models.sources import DataSource
from app.db.session import get_db

router = APIRouter(prefix=API_PREFIX)

SECONDS_PER_DAY = 86400

# Разрешения, которые интерфейс получает в /capabilities, чтобы показать или скрыть разделы и кнопки.
CAPABILITY_PERMISSIONS = (
    "production.read",
    "evidence.read",
    "ai.ask",
    "decisions.confirm",
    "decisions.propose",
    "notes.create",
    "sources.import",
    "sources.raw.read",
    "sources.metadata.read",
    "scenarios.read",
    "scenarios.create",
    "runs.control_own",
    "org.members.read",
    "org.members.invite",
)

# Порядок источников в переключателе: учебный импорт, поток со станка, прогоны; прочие — в конце.
SOURCE_KIND_ORDER = {"import": 0, "stream": 1, "replay": 2}
SOURCE_KIND_OTHER = 9


def _set_session_cookie(response: Response, token: str) -> None:
    """Ставит cookie сессии: httpOnly (недоступна скриптам), SameSite=Lax (защита от CSRF для JSON-API)."""
    settings = get_settings()
    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=settings.session_days * SECONDS_PER_DAY,
    )


# =====================================================================================================
# Вход и профиль
# =====================================================================================================


class LoginIn(BaseModel):
    """Логин и пароль личной учётной записи."""

    username: str
    password: str


@router.post("/auth/login")
def login(body: LoginIn, response: Response, db: Session = Depends(get_db)):
    """Вход по логину и паролю; ставит cookie сессии. Доступно без входа; ошибка — 401 invalid_credentials."""
    user = db.scalar(select(User).where(User.username == body.username.strip().lower()))
    # один ответ для неизвестного логина, неверного пароля и отключённой учётки — не подсказываем, что из них
    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, {"code": "invalid_credentials", "message": "Неверный логин или пароль."})
    token = create_session(db, user)
    _set_session_cookie(response, token)
    return {"ok": True}


@router.post("/auth/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    """Выход: удаляет сессию на сервере и cookie. Доступно без входа (повторный выход безопасен)."""
    drop_session(db, request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Текущий пользователь и его активные организации с назначениями ролей. Требуется вход."""
    titles = role_titles()
    orgs = []
    for ms in db.scalars(select(Membership).where(Membership.user_id == user.id, Membership.status == "active")):
        org = db.get(Organization, ms.organization_id)
        orgs.append(
            {
                "slug": org.slug,
                "title": org.title,
                "assignments": [
                    {
                        "role": a.role,
                        "role_title": titles.get(a.role, a.role),
                        "scope_type": a.scope_type,
                        "scope_ids": a.scope_ids,
                    }
                    for a in ms.assignments
                ],
            }
        )
    return {"user": {"username": user.username, "display_name": user.display_name}, "organizations": orgs}


@router.get("/organizations/{org_slug}/capabilities")
def capabilities(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Роли, разрешения по станкам и источники — только для отображения интерфейса. Требуется членство."""
    sources = sorted(
        db.scalars(select(DataSource).where(DataSource.organization_id == ctx.org.id)).all(),
        key=lambda s: (SOURCE_KIND_ORDER.get(s.kind, SOURCE_KIND_OTHER), s.slug),
    )
    return {
        "organization": {"slug": ctx.org.slug, "title": ctx.org.title},
        "roles": sorted(ctx.roles),
        "permissions": {
            p: {"any": ctx.can_any(p), "machines": sorted(ctx.machines_with(p))} for p in CAPABILITY_PERMISSIONS
        },
        "sources": [{"slug": s.slug, "title": s.title, "kind": s.kind} for s in sources]
        if ctx.can_any("sources.metadata.read")
        else [],
    }


# =====================================================================================================
# Участники и доступ (экран 17; правила — в members.py)
# =====================================================================================================


class AssignmentIn(BaseModel):
    """Назначение роли: scope_type — organization / area / machine; scope_ids — slug участков или станки."""

    role: str
    scope_type: str
    scope_ids: list[str] = []


class AssignmentsIn(BaseModel):
    """Полный новый набор назначений участника; expected_revision — версия, которую видел клиент."""

    assignments: list[AssignmentIn]
    expected_revision: int


class InvitationIn(BaseModel):
    """Приглашение с заранее заданными назначениями и необязательной подписью."""

    assignments: list[AssignmentIn]
    label: str | None = Field(default=None, max_length=128)


class AcceptIn(BaseModel):
    """Токен приглашения из ссылки."""

    token: str


class AcceptNewIn(BaseModel):
    """Токен приглашения и данные новой личной учётной записи."""

    token: str
    username: str = Field(max_length=64)
    display_name: str = Field(max_length=128)
    password: str = Field(max_length=256)


@router.get("/organizations/{org_slug}/members")
def members_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Участники, их роли и области, справочник ролей. Право org.members.read."""
    return members.list_members(db, ctx)


@router.put("/organizations/{org_slug}/members/{membership_id}/assignments")
def members_assign(
    membership_id: str, body: AssignmentsIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Замена назначений участника. Базовые роли — org.roles.basic, привилегированные и владелец — только владелец."""
    members.set_assignments(db, ctx, membership_id, [a.model_dump() for a in body.assignments], body.expected_revision)
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/disable")
def members_disable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Блокировка участника (не себя и не последнего владельца). Право org.members.disable."""
    members.set_status(db, ctx, membership_id, "disabled")
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/enable")
def members_enable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Разблокировка участника. Право org.members.disable."""
    members.set_status(db, ctx, membership_id, "active")
    return members.list_members(db, ctx)


@router.get("/organizations/{org_slug}/members/{membership_id}/audit")
def members_audit(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """История изменений доступа участника. Право org.members.read."""
    return {"data": members.member_audit(db, ctx, membership_id)}


@router.get("/organizations/{org_slug}/invitations")
def invitations_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Приглашения организации со статусами. Право org.members.read."""
    return {"data": members.list_invitations(db, ctx)}


@router.post("/organizations/{org_slug}/invitations", status_code=201)
def invitations_create(body: InvitationIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Одноразовое приглашение на 7 дней; токен показывается один раз. Право org.members.invite."""
    inv, token = members.create_invitation(db, ctx, [a.model_dump() for a in body.assignments], body.label)
    # Почтового адаптера нет: ссылку честно отдаём для копирования, токен показывается один раз.
    return {
        "id": inv.id,
        "token": token,
        "path": f"/invite/{token}",
        "expires_at": timezone.iso(inv.expires_at),
        "delivery": "copy_link",
    }


@router.post("/organizations/{org_slug}/invitations/{invitation_id}/revoke")
def invitations_revoke(invitation_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Отзыв действующего приглашения. Право org.members.invite."""
    members.revoke_invitation(db, ctx, invitation_id)
    return {"ok": True}


@router.get("/invitations/lookup")
def invitation_lookup(token: str, db: Session = Depends(get_db)):
    """Что даёт приглашение (организация, роли). Доступно без входа по действующему токену."""
    return members.lookup_invitation(db, token)


@router.post("/invitations/accept")
def invitation_accept(body: AcceptIn, user: User = Depends(current_user), db: Session = Depends(get_db)):
    """Принятие приглашения существующим пользователем. Требуется вход."""
    ms = members.accept_as_user(db, body.token, user)
    return {"organization": db.get(Organization, ms.organization_id).slug}


@router.post("/invitations/accept-new")
def invitation_accept_new(body: AcceptNewIn, response: Response, db: Session = Depends(get_db)):
    """Создание учётной записи по приглашению и вход. Доступно без входа, только с действующим токеном."""
    user, token = members.accept_new_account(db, body.token, body.username, body.display_name, body.password)
    _set_session_cookie(response, token)
    return {"username": user.username}
