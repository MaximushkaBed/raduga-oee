"""Участники, назначения ролей с областями, блокировка, приглашения и аудит (экран 17).

Правила (roles_and_permissions.md, permissions.json):
- базовые роли (operator, analyst, maintenance, quality, viewer) назначают Owner и Admin;
- master, manager, admin назначает и снимает только Owner; owner — только Owner;
- нельзя лишить активного владения или заблокировать последнего владельца; себя не блокируют;
- Owner и Admin действуют на всю организацию; остальные роли — организация, участок или станки;
- любое изменение пишется в аудит; следующий запрос участника уже видит новую область.
"""

from __future__ import annotations

import json
import secrets
from datetime import timedelta
from functools import lru_cache

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from . import models as m
from .auth import OrgContext, _token_hash, create_session, hash_password, permission_matrix, role_titles
from .config import REPO_DIR
from .db import utcnow
from .services import iso

INVITATION_DAYS = 7
ORG_ONLY_ROLES = {"owner", "admin"}


@lru_cache
def _policy() -> dict:
    return json.loads((REPO_DIR / "spec" / "contracts" / "permissions.json").read_text(encoding="utf-8"))


def basic_roles() -> set[str]:
    return set(_policy()["basic_assignable_roles"])


def privileged_roles() -> set[str]:
    return set(_policy()["privileged_assignable_roles"])


def role_catalog() -> list[dict]:
    titles = role_titles()
    matrix = permission_matrix()
    out = []
    for role in ("owner", "admin", "manager", "master", "operator", "analyst", "maintenance", "quality", "viewer"):
        out.append(
            {
                "role": role,
                "title": titles[role],
                "level": "owner" if role == "owner" else "privileged" if role in privileged_roles() else "basic",
                "org_only": role in ORG_ONLY_ROLES,
                "permissions": sorted(p for p, roles in matrix.items() if role in roles),
            }
        )
    return out


def _err(status: int, code: str, message: str, details: dict | None = None):
    return HTTPException(status, {"code": code, "message": message, "details": details or {}})


def _catalog(db: Session, org_id: str) -> tuple[dict[str, str], dict[str, str]]:
    areas = {a.slug: a.title for a in db.scalars(select(m.Area).where(m.Area.organization_id == org_id))}
    machines = {
        mc.external_id: mc.title for mc in db.scalars(select(m.Machine).where(m.Machine.organization_id == org_id))
    }
    return areas, machines


def normalize(db: Session, org_id: str, items: list[dict]) -> list[dict]:
    """Проверяет и нормализует назначения: роль, тип области и существующие участки/станки."""
    areas, machines = _catalog(db, org_id)
    titles = role_titles()
    seen = set()
    out = []
    for i, it in enumerate(items):
        role, scope_type = it.get("role"), it.get("scope_type")
        ids = sorted(set(it.get("scope_ids") or []))
        if role not in titles:
            raise _err(422, "unknown_role", "Неизвестная роль.", {"index": i})
        if scope_type not in ("organization", "area", "machine"):
            raise _err(422, "invalid_scope", "Неизвестный тип области.", {"index": i})
        if role in ORG_ONLY_ROLES and scope_type != "organization":
            raise _err(422, "invalid_scope", f"Роль «{titles[role]}» действует на всю организацию.", {"index": i})
        if scope_type == "organization":
            ids = []
        elif not ids:
            raise _err(422, "invalid_scope", "Выберите участок или хотя бы один станок.", {"index": i})
        elif scope_type == "area" and not set(ids) <= set(areas):
            raise _err(422, "unknown_area", "Участок не найден.", {"index": i})
        elif scope_type == "machine" and not set(ids) <= set(machines):
            raise _err(422, "unknown_machine", "Станок не найден.", {"index": i})
        if role in seen:
            raise _err(
                422,
                "duplicate_role",
                f"Роль «{titles[role]}» указана дважды: объедините области в одном блоке.",
                {"index": i},
            )
        seen.add(role)
        out.append({"role": role, "scope_type": scope_type, "scope_ids": ids})
    return out


def _key(a: dict) -> tuple:
    return (a["role"], a["scope_type"], tuple(sorted(a["scope_ids"])))


def check_assignment_rights(ctx: OrgContext, before: list[dict], after: list[dict]) -> None:
    """Кто какие изменения может делать: сравниваются добавленные и снятые пары (роль, область)."""
    changed = {_key(a) for a in before} ^ {_key(a) for a in after}
    roles = {k[0] for k in changed}
    if not roles:
        return
    if "owner" in roles and not ctx.can("org.ownership.manage"):
        raise _err(403, "forbidden", "Назначать и снимать владельца может только владелец.")
    if roles & privileged_roles() and not ctx.can("org.roles.privileged"):
        raise _err(403, "forbidden", "Мастера, руководителя и администратора назначает только владелец.")
    if roles & basic_roles() and not ctx.can("org.roles.basic"):
        raise _err(403, "forbidden", "Недостаточно прав для назначения ролей.")


def _active_owner_count(db: Session, org_id: str, exclude_membership: str | None = None) -> int:
    n = 0
    for ms in db.scalars(
        select(m.Membership).where(m.Membership.organization_id == org_id, m.Membership.status == "active")
    ):
        if ms.id == exclude_membership:
            continue
        if any(a.role == "owner" for a in ms.assignments):
            n += 1
    return n


def _assignments(ms: m.Membership) -> list[dict]:
    return sorted(
        ({"role": a.role, "scope_type": a.scope_type, "scope_ids": sorted(a.scope_ids or [])} for a in ms.assignments),
        key=lambda a: a["role"],
    )


def _audit(
    db: Session,
    ctx: OrgContext,
    action: str,
    membership_id: str | None = None,
    invitation_id: str | None = None,
    before=None,
    after=None,
):
    db.add(
        m.AccessAudit(
            organization_id=ctx.org.id,
            actor_user_id=ctx.user.id,
            membership_id=membership_id,
            invitation_id=invitation_id,
            action=action,
            before=before,
            after=after,
        )
    )


def scope_text(a: dict, areas: dict[str, str]) -> str:
    if a["role"] in ORG_ONLY_ROLES:
        return "Настройки организации" if a["role"] == "admin" else "Вся организация"
    if a["scope_type"] == "organization":
        return "Вся компания"
    if a["scope_type"] == "area":
        return ", ".join(areas.get(x, x) for x in a["scope_ids"])
    return ", ".join(a["scope_ids"])


def _get_membership(db: Session, ctx: OrgContext, membership_id: str) -> m.Membership:
    ms = db.get(m.Membership, membership_id)
    if ms is None or ms.organization_id != ctx.org.id:
        raise _err(404, "not_found", "Участник не найден.")
    return ms


def _require(ctx: OrgContext, perm: str):
    if not ctx.can(perm):
        raise _err(403, "forbidden", "Недостаточно прав для управления участниками.")


# ---------------------------------------------------------------- чтение


def list_members(db: Session, ctx: OrgContext) -> dict:
    _require(ctx, "org.members.read")
    areas, machines = _catalog(db, ctx.org.id)
    titles = role_titles()
    order = {r["role"]: i for i, r in enumerate(role_catalog())}
    # порядок строк как в макете 17: владелец, производственные роли, технический администратор в конце
    display = {
        r: i
        for i, r in enumerate(
            ("owner", "manager", "master", "operator", "analyst", "maintenance", "quality", "viewer", "admin")
        )
    }
    rows = []
    for ms in db.scalars(select(m.Membership).where(m.Membership.organization_id == ctx.org.id)):
        user = db.get(m.User, ms.user_id)
        assigns = _assignments(ms)
        assigns.sort(key=lambda a: order[a["role"]])
        rows.append(
            {
                "id": ms.id,
                "user": {"username": user.username, "display_name": user.display_name, "email": user.email},
                "status": ms.status,
                "revision": ms.revision,
                "is_self": user.id == ctx.user.id,
                "assignments": [
                    {**a, "role_title": titles[a["role"]], "scope_text": scope_text(a, areas)} for a in assigns
                ],
            }
        )
    rows.sort(
        key=lambda r: (min((display[a["role"]] for a in r["assignments"]), default=99), r["user"]["display_name"])
    )
    area_rows = []
    for a in db.scalars(select(m.Area).where(m.Area.organization_id == ctx.org.id)):
        area_rows.append(
            {
                "slug": a.slug,
                "title": a.title,
                "machines": sorted(
                    mc.external_id for mc in db.scalars(select(m.Machine).where(m.Machine.area_id == a.id))
                ),
            }
        )
    return {
        "organization": {"slug": ctx.org.slug, "title": ctx.org.title},
        "members": rows,
        "catalog": {"areas": area_rows, "machines": sorted(machines)},
        "roles": role_catalog(),
        "abilities": {
            "assign_basic": ctx.can("org.roles.basic"),
            "assign_privileged": ctx.can("org.roles.privileged"),
            "manage_ownership": ctx.can("org.ownership.manage"),
            "disable": ctx.can("org.members.disable"),
            "invite": ctx.can("org.members.invite"),
        },
    }


def member_audit(db: Session, ctx: OrgContext, membership_id: str) -> list[dict]:
    _require(ctx, "org.members.read")
    ms = _get_membership(db, ctx, membership_id)
    out = []
    for a in db.scalars(
        select(m.AccessAudit).where(m.AccessAudit.membership_id == ms.id).order_by(m.AccessAudit.created_at.desc())
    ):
        actor = db.get(m.User, a.actor_user_id) if a.actor_user_id else None
        out.append(
            {
                "action": a.action,
                "actor": actor.display_name if actor else None,
                "before": a.before,
                "after": a.after,
                "created_at": iso(a.created_at),
            }
        )
    return out


# ---------------------------------------------------------------- изменения


def set_assignments(
    db: Session, ctx: OrgContext, membership_id: str, items: list[dict], expected_revision: int
) -> m.Membership:
    _require(ctx, "org.roles.basic")
    ms = _get_membership(db, ctx, membership_id)
    if ms.user_id == ctx.user.id and not ctx.can("org.ownership.manage"):
        # иначе администратор выдал бы себе «Наблюдателя» и получил производственные данные
        raise _err(403, "forbidden", "Свои роли может менять только владелец организации.")
    before = _assignments(ms)
    after = normalize(db, ctx.org.id, items)
    if not after:
        raise _err(422, "no_roles", "Оставьте хотя бы одну роль или заблокируйте участника.")
    if ms.revision != expected_revision:
        raise _err(
            409, "version_conflict", "Доступ участника изменился. Обновите данные.", {"current_revision": ms.revision}
        )
    check_assignment_rights(ctx, before, after)
    loses_owner = any(a["role"] == "owner" for a in before) and not any(a["role"] == "owner" for a in after)
    if loses_owner and ms.status == "active" and _active_owner_count(db, ctx.org.id, exclude_membership=ms.id) == 0:
        raise _err(409, "last_owner", "Нельзя снять последнего активного владельца: сначала назначьте другого.")
    if {_key(a) for a in before} == {_key(a) for a in after}:
        return ms
    ms.assignments.clear()
    db.flush()
    for a in after:
        ms.assignments.append(m.RoleAssignment(role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]))
    ms.revision += 1
    _audit(db, ctx, "assignments_changed", membership_id=ms.id, before=before, after=after)
    db.commit()
    return ms


def set_status(db: Session, ctx: OrgContext, membership_id: str, status: str) -> m.Membership:
    _require(ctx, "org.members.disable")
    ms = _get_membership(db, ctx, membership_id)
    if ms.user_id == ctx.user.id:
        raise _err(409, "self_disable", "Нельзя заблокировать самого себя.")
    roles = {a.role for a in ms.assignments}
    if roles & (privileged_roles() | {"owner"}) and not ctx.can("org.roles.privileged"):
        raise _err(
            403, "forbidden", "Блокировать владельца, администратора, руководителя и мастера может только владелец."
        )
    if status == "disabled" and "owner" in roles and _active_owner_count(db, ctx.org.id, exclude_membership=ms.id) == 0:
        raise _err(409, "last_owner", "Нельзя заблокировать последнего активного владельца.")
    if ms.status != status:
        _audit(
            db,
            ctx,
            "member_disabled" if status == "disabled" else "member_enabled",
            membership_id=ms.id,
            before={"status": ms.status},
            after={"status": status},
        )
        ms.status = status
        ms.revision += 1
        db.commit()
    return ms


# ---------------------------------------------------------------- приглашения


def create_invitation(db: Session, ctx: OrgContext, items: list[dict], label: str | None) -> tuple[m.Invitation, str]:
    _require(ctx, "org.members.invite")
    after = normalize(db, ctx.org.id, items)
    if not after:
        raise _err(422, "no_roles", "Укажите хотя бы одну роль.")
    check_assignment_rights(ctx, [], after)
    token = secrets.token_urlsafe(24)
    inv = m.Invitation(
        organization_id=ctx.org.id,
        token_hash=_token_hash(token),
        label=(label or "").strip() or None,
        assignments=after,
        created_by=ctx.user.id,
        expires_at=utcnow() + timedelta(days=INVITATION_DAYS),
    )
    db.add(inv)
    db.flush()
    _audit(db, ctx, "invitation_created", invitation_id=inv.id, after={"label": inv.label, "assignments": after})
    db.commit()
    return inv, token


def invitation_status(inv: m.Invitation) -> str:
    if inv.revoked_at:
        return "revoked"
    if inv.accepted_at:
        return "accepted"
    if inv.expires_at < utcnow():
        return "expired"
    return "pending"


def list_invitations(db: Session, ctx: OrgContext) -> list[dict]:
    _require(ctx, "org.members.read")
    areas, _ = _catalog(db, ctx.org.id)
    titles = role_titles()
    out = []
    for inv in db.scalars(
        select(m.Invitation).where(m.Invitation.organization_id == ctx.org.id).order_by(m.Invitation.created_at.desc())
    ):
        author = db.get(m.User, inv.created_by)
        accepted = db.get(m.User, inv.accepted_by) if inv.accepted_by else None
        out.append(
            {
                "id": inv.id,
                "label": inv.label,
                "status": invitation_status(inv),
                "assignments": [
                    {**a, "role_title": titles[a["role"]], "scope_text": scope_text(a, areas)} for a in inv.assignments
                ],
                "created_by": author.display_name,
                "created_at": iso(inv.created_at),
                "expires_at": iso(inv.expires_at),
                "accepted_by": accepted.display_name if accepted else None,
            }
        )
    return out


def revoke_invitation(db: Session, ctx: OrgContext, invitation_id: str) -> None:
    _require(ctx, "org.members.invite")
    inv = db.get(m.Invitation, invitation_id)
    if inv is None or inv.organization_id != ctx.org.id:
        raise _err(404, "not_found", "Приглашение не найдено.")
    if invitation_status(inv) != "pending":
        raise _err(409, "invitation_closed", "Приглашение уже использовано, отозвано или истекло.")
    inv.revoked_at = utcnow()
    _audit(db, ctx, "invitation_revoked", invitation_id=inv.id)
    db.commit()


def _open_invitation(db: Session, token: str) -> m.Invitation:
    inv = db.scalar(select(m.Invitation).where(m.Invitation.token_hash == _token_hash(token)))
    if inv is None:
        raise _err(404, "invitation_not_found", "Приглашение не найдено.")
    st = invitation_status(inv)
    if st != "pending":
        raise _err(
            410,
            f"invitation_{st}",
            {
                "accepted": "Приглашение уже использовано.",
                "revoked": "Приглашение отозвано.",
                "expired": "Срок приглашения истёк.",
            }[st],
        )
    return inv


def lookup_invitation(db: Session, token: str) -> dict:
    inv = _open_invitation(db, token)
    org = db.get(m.Organization, inv.organization_id)
    areas, _ = _catalog(db, org.id)
    titles = role_titles()
    return {
        "organization": org.title,
        "label": inv.label,
        "expires_at": iso(inv.expires_at),
        "assignments": [{"role_title": titles[a["role"]], "scope_text": scope_text(a, areas)} for a in inv.assignments],
    }


def _accept(db: Session, inv: m.Invitation, user: m.User) -> m.Membership:
    existing = db.scalar(
        select(m.Membership).where(m.Membership.user_id == user.id, m.Membership.organization_id == inv.organization_id)
    )
    if existing is not None:
        raise _err(409, "already_member", "Вы уже участник этой организации: роли меняет владелец или администратор.")
    claimed = db.execute(
        update(m.Invitation)
        .where(m.Invitation.id == inv.id, m.Invitation.accepted_at.is_(None), m.Invitation.revoked_at.is_(None))
        .values(accepted_at=utcnow(), accepted_by=user.id)
    )
    if claimed.rowcount != 1:  # ссылку уже принял кто-то другой в ту же секунду
        db.rollback()
        raise _err(410, "invitation_accepted", "Приглашение уже использовано.")
    ms = m.Membership(user_id=user.id, organization_id=inv.organization_id, status="active", revision=1)
    db.add(ms)
    db.flush()
    for a in inv.assignments:
        ms.assignments.append(m.RoleAssignment(role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]))
    db.add(
        m.AccessAudit(
            organization_id=inv.organization_id,
            actor_user_id=user.id,
            membership_id=ms.id,
            invitation_id=inv.id,
            action="invitation_accepted",
            after=inv.assignments,
        )
    )
    return ms


def accept_as_user(db: Session, token: str, user: m.User) -> m.Membership:
    inv = _open_invitation(db, token)
    ms = _accept(db, inv, user)
    db.commit()
    return ms


def accept_new_account(db: Session, token: str, username: str, display_name: str, password: str) -> tuple[m.User, str]:
    """Новый сотрудник создаёт личную учётную запись только по действующему приглашению."""
    inv = _open_invitation(db, token)
    username = username.strip().lower()
    if not username or not username.replace("_", "").replace(".", "").replace("-", "").isalnum() or len(username) > 64:
        raise _err(422, "invalid_username", "Логин: латинские буквы, цифры, точка, дефис или подчёркивание.")
    if len(password) < 8:
        raise _err(422, "weak_password", "Пароль должен быть не короче 8 символов.")
    if not display_name.strip():
        raise _err(422, "required", "Укажите имя.")
    if db.scalar(select(m.User).where(m.User.username == username)):
        raise _err(409, "username_taken", "Такой логин уже занят. Если это вы — войдите и примите приглашение.")
    user = m.User(username=username, display_name=display_name.strip(), password_hash=hash_password(password))
    db.add(user)
    db.flush()
    _accept(db, inv, user)
    db.commit()
    return user, create_session(db, user)
