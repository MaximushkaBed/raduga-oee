"""Участники организации: назначения ролей с областями, блокировка, приглашения и аудит (экран 17).

Правила (spec/docs/roles_and_permissions.md, spec/contracts/permissions.json):
- базовые роли (operator, analyst, maintenance, quality, viewer) назначают Owner и Admin;
- master, manager, admin назначает и снимает только Owner; owner — только Owner;
- свои назначения меняет только Owner: иначе администратор выдал бы себе производственную роль
  и получил доступ к данным, которых его роль не даёт (review.md, п. 2);
- нельзя снять или заблокировать последнего активного владельца; себя не блокируют;
- Owner и Admin действуют на всю организацию; остальные роли — организация, участок или станки;
- любое изменение пишется в access_audit; следующий запрос участника уже видит новую область,
  потому что OrgContext строится заново на каждый запрос.
Назначения версионируются (memberships.revision): устаревшая expected_revision — 409 version_conflict.
Приглашение — одноразовая ссылка на INVITATION_DAYS дней; в БД хранится только хеш токена.
См. spec/docs/roles_and_permissions.md.

Что модуль намеренно НЕ делает: не проверяет доступ к производственным данным (это OrgContext в auth.py)
и не отправляет приглашения почтой — ссылку отдают для копирования.
"""

from __future__ import annotations

import json
import secrets
from datetime import timedelta
from functools import lru_cache

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext, create_session, hash_password, permission_matrix, role_titles, token_digest
from app.accounts.demo_accounts import is_role_switch_account
from app.core.config import CONTRACTS_DIR
from app.core.timezone import iso
from app.db.models.accounts import AccessAudit, Invitation, Membership, Organization, RoleAssignment, User
from app.db.models.equipment import Area, Machine
from app.db.types import utcnow

INVITATION_DAYS = 7
INVITATION_TOKEN_BYTES = 24
# Роли, которые по смыслу относятся ко всей организации и не сужаются до участка или станка.
ORG_ONLY_ROLES = {"owner", "admin"}
MIN_PASSWORD_LENGTH = 8
MAX_USERNAME_LENGTH = 64

# Порядок ролей в справочнике и внутри строки участника: от старшей к младшей.
ROLE_CATALOG_ORDER = ("owner", "admin", "manager", "master", "operator", "analyst", "maintenance", "quality", "viewer")
# Порядок строк участников как в макете 17: владелец, производственные роли, технический администратор в конце.
MEMBER_DISPLAY_ORDER = (
    "owner",
    "manager",
    "master",
    "operator",
    "analyst",
    "maintenance",
    "quality",
    "viewer",
    "admin",
)
NO_ROLE_RANK = 99  # участник без назначений — в конце списка


@lru_cache
def _policy() -> dict:
    """Политика назначения ролей из permissions.json (кто какие роли может выдавать)."""
    return json.loads((CONTRACTS_DIR / "permissions.json").read_text(encoding="utf-8"))


def basic_roles() -> set[str]:
    """Роли, которые назначают Owner и Admin."""
    return set(_policy()["basic_assignable_roles"])


def privileged_roles() -> set[str]:
    """Роли, которые назначает только Owner (master, manager, admin)."""
    return set(_policy()["privileged_assignable_roles"])


def role_catalog() -> list[dict]:
    """Справочник ролей для экрана: название, уровень (owner / privileged / basic), только ли на организацию,
    список разрешений из матрицы."""
    titles = role_titles()
    matrix = permission_matrix()
    out = []
    for role in ROLE_CATALOG_ORDER:
        if role == "owner":
            level = "owner"
        elif role in privileged_roles():
            level = "privileged"
        else:
            level = "basic"
        out.append(
            {
                "role": role,
                "title": titles[role],
                "level": level,
                "org_only": role in ORG_ONLY_ROLES,
                "permissions": sorted(p for p, roles in matrix.items() if role in roles),
            }
        )
    return out


def _err(status: int, code: str, message: str, details: dict | None = None):
    """HTTPException в общем формате ошибки API; details всегда объект (пустой, если нечего добавить)."""
    return HTTPException(status, {"code": code, "message": message, "details": details or {}})


def _catalog(db: Session, org_id: str) -> tuple[dict[str, str], dict[str, str]]:
    """Участки (slug → название) и станки (external_id → название) организации."""
    areas = {a.slug: a.title for a in db.scalars(select(Area).where(Area.organization_id == org_id))}
    machines = {mc.external_id: mc.title for mc in db.scalars(select(Machine).where(Machine.organization_id == org_id))}
    return areas, machines


def normalize(db: Session, org_id: str, items: list[dict]) -> list[dict]:
    """Проверяет и нормализует назначения: роль, тип области и существование участков и станков.

    Ошибки — 422 с index назначения в details. Каждая роль — не больше одного раза (области одной роли
    объединяются в одном блоке); для области «организация» scope_ids очищается, для остальных сортируется.
    """
    areas, machines = _catalog(db, org_id)
    titles = role_titles()
    seen = set()
    out = []
    for i, item in enumerate(items):
        role, scope_type = item.get("role"), item.get("scope_type")
        ids = sorted(set(item.get("scope_ids") or []))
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
    """Сравнимый ключ назначения (роль, тип области, области) — для поиска добавленных и снятых."""
    return (a["role"], a["scope_type"], tuple(sorted(a["scope_ids"])))


def check_assignment_rights(ctx: OrgContext, before: list[dict], after: list[dict]) -> None:
    """Проверяет, может ли пользователь сделать это изменение назначений; иначе 403.

    Сравниваются только добавленные и снятые пары (роль, область): если владелец когда-то выдал мастера,
    администратор всё равно может поменять участнику базовую роль, не трогая мастера.
    """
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
    """Число активных владельцев организации, не считая exclude_membership (того, кого меняем)."""
    owners = 0
    for ms in db.scalars(select(Membership).where(Membership.organization_id == org_id, Membership.status == "active")):
        if ms.id == exclude_membership:
            continue
        if any(a.role == "owner" for a in ms.assignments):
            owners += 1
    return owners


def _assignments(ms: Membership) -> list[dict]:
    """Назначения участника как список словарей, отсортированный по роли (для сравнения и аудита)."""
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
    """Добавляет запись в access_audit в текущей транзакции (коммитит вызывающая функция вместе с изменением)."""
    db.add(
        AccessAudit(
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
    """Область назначения словами для экрана: «Вся компания», названия участков или список станков."""
    if a["role"] in ORG_ONLY_ROLES:
        # администратор управляет настройками, но не видит производственные данные — подпись это подчёркивает
        return "Настройки организации" if a["role"] == "admin" else "Вся организация"
    if a["scope_type"] == "organization":
        return "Вся компания"
    if a["scope_type"] == "area":
        return ", ".join(areas.get(x, x) for x in a["scope_ids"])
    return ", ".join(a["scope_ids"])


def _get_membership(db: Session, ctx: OrgContext, membership_id: str) -> Membership:
    """Членство в организации контекста; чужое или отсутствующее — 404."""
    ms = db.get(Membership, membership_id)
    if ms is None or ms.organization_id != ctx.org.id:
        raise _err(404, "not_found", "Участник не найден.")
    return ms


def _require(ctx: OrgContext, perm: str):
    """403, если нет разрешения на управление участниками (действует на всю организацию, без станка)."""
    if not ctx.can(perm):
        raise _err(403, "forbidden", "Недостаточно прав для управления участниками.")


# =====================================================================================================
# Чтение
# =====================================================================================================


def list_members(db: Session, ctx: OrgContext) -> dict:
    """Экран 17: участники с назначениями, справочник участков, станков и ролей, доступные действия.

    Требует org.members.read. abilities — только для показа кнопок; каждое изменение проверяется заново.
    """
    _require(ctx, "org.members.read")
    areas, machines = _catalog(db, ctx.org.id)
    titles = role_titles()
    catalog_rank = {r["role"]: i for i, r in enumerate(role_catalog())}
    display_rank = {role: i for i, role in enumerate(MEMBER_DISPLAY_ORDER)}
    rows = []
    for ms in db.scalars(select(Membership).where(Membership.organization_id == ctx.org.id)):
        user = db.get(User, ms.user_id)
        assigns = _assignments(ms)
        assigns.sort(key=lambda a: catalog_rank[a["role"]])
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
    # строка участника стоит по его старшей (в порядке макета) роли, внутри — по имени
    rows.sort(
        key=lambda r: (
            min((display_rank[a["role"]] for a in r["assignments"]), default=NO_ROLE_RANK),
            r["user"]["display_name"],
        )
    )
    area_rows = []
    for a in db.scalars(select(Area).where(Area.organization_id == ctx.org.id)):
        area_rows.append(
            {
                "slug": a.slug,
                "title": a.title,
                "machines": sorted(mc.external_id for mc in db.scalars(select(Machine).where(Machine.area_id == a.id))),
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
    """История изменений доступа участника, новые сверху. Требует org.members.read."""
    _require(ctx, "org.members.read")
    ms = _get_membership(db, ctx, membership_id)
    out = []
    for entry in db.scalars(
        select(AccessAudit).where(AccessAudit.membership_id == ms.id).order_by(AccessAudit.created_at.desc())
    ):
        actor = db.get(User, entry.actor_user_id) if entry.actor_user_id else None
        out.append(
            {
                "action": entry.action,
                "actor": actor.display_name if actor else None,
                "before": entry.before,
                "after": entry.after,
                "created_at": iso(entry.created_at),
            }
        )
    return out


# =====================================================================================================
# Изменения
# =====================================================================================================


def set_assignments(
    db: Session, ctx: OrgContext, membership_id: str, items: list[dict], expected_revision: int
) -> Membership:
    """Заменяет назначения участника целиком новым набором.

    Порядок проверок: org.roles.basic (403) → свои роли меняет только владелец (403) → нормализация (422)
    → пустой набор (422 no_roles: для отключения есть блокировка) → expected_revision (409 version_conflict)
    → права на каждую изменённую роль (403) → последний владелец (409 last_owner).
    Без фактических изменений версия не растёт и аудит не пишется.
    """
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
    db.flush()  # удалить старые строки до вставки новых в той же транзакции
    for a in after:
        ms.assignments.append(RoleAssignment(role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]))
    ms.revision += 1
    _audit(db, ctx, "assignments_changed", membership_id=ms.id, before=before, after=after)
    db.commit()
    return ms


def set_status(db: Session, ctx: OrgContext, membership_id: str, status: str) -> Membership:
    """Блокирует (disabled) или разблокирует (active) участника.

    Требует org.members.disable. Себя заблокировать нельзя (409 self_disable); владельца, администратора,
    руководителя и мастера блокирует только владелец (403); последнего активного владельца — нельзя
    (409 last_owner). Заблокированный участник со следующего запроса получает 404 по организации.
    """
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


# =====================================================================================================
# Приглашения
# =====================================================================================================


def create_invitation(db: Session, ctx: OrgContext, items: list[dict], label: str | None) -> tuple[Invitation, str]:
    """Создаёт приглашение с назначениями и возвращает (запись, токен).

    Требует org.members.invite и тех же прав на роли, что и прямое назначение (нельзя пригласить
    в роль, которую сам выдать не можешь). Токен возвращается один раз: в БД — только его хеш.
    """
    _require(ctx, "org.members.invite")
    after = normalize(db, ctx.org.id, items)
    if not after:
        raise _err(422, "no_roles", "Укажите хотя бы одну роль.")
    check_assignment_rights(ctx, [], after)
    token = secrets.token_urlsafe(INVITATION_TOKEN_BYTES)
    inv = Invitation(
        organization_id=ctx.org.id,
        token_hash=token_digest(token),
        label=(label or "").strip() or None,
        assignments=after,
        created_by=ctx.user.id,
        expires_at=utcnow() + timedelta(days=INVITATION_DAYS),
    )
    db.add(inv)
    db.flush()  # нужен inv.id для записи аудита
    _audit(db, ctx, "invitation_created", invitation_id=inv.id, after={"label": inv.label, "assignments": after})
    db.commit()
    return inv, token


def invitation_status(inv: Invitation) -> str:
    """Статус приглашения: revoked, accepted, expired или pending (в этом порядке приоритета)."""
    if inv.revoked_at:
        return "revoked"
    if inv.accepted_at:
        return "accepted"
    if inv.expires_at <= utcnow():
        return "expired"
    return "pending"


def list_invitations(db: Session, ctx: OrgContext) -> list[dict]:
    """Приглашения организации, новые сверху, со статусом и областями словами. Требует org.members.read."""
    _require(ctx, "org.members.read")
    areas, _ = _catalog(db, ctx.org.id)
    titles = role_titles()
    out = []
    for inv in db.scalars(
        select(Invitation).where(Invitation.organization_id == ctx.org.id).order_by(Invitation.created_at.desc())
    ):
        author = db.get(User, inv.created_by)
        accepted = db.get(User, inv.accepted_by) if inv.accepted_by else None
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
    """Отзывает действующее приглашение. Требует org.members.invite; чужое — 404; уже закрытое — 409."""
    _require(ctx, "org.members.invite")
    inv = db.scalar(
        select(Invitation)
        .where(Invitation.id == invitation_id, Invitation.organization_id == ctx.org.id)
        .with_for_update()
    )
    if inv is None or inv.organization_id != ctx.org.id:
        raise _err(404, "not_found", "Приглашение не найдено.")
    if invitation_status(inv) != "pending":
        raise _err(409, "invitation_closed", "Приглашение уже использовано, отозвано или истекло.")
    inv.revoked_at = utcnow()
    _audit(db, ctx, "invitation_revoked", invitation_id=inv.id)
    db.commit()


def _open_invitation(db: Session, token: str, *, for_update: bool = False) -> Invitation:
    """Действующее приглашение по токену; неизвестный токен — 404, закрытое — 410 с причиной в коде."""
    query = select(Invitation).where(Invitation.token_hash == token_digest(token))
    inv = db.scalar(query.with_for_update() if for_update else query)
    if inv is None:
        raise _err(404, "invitation_not_found", "Приглашение не найдено.")
    status = invitation_status(inv)
    if status != "pending":
        raise _err(
            410,
            f"invitation_{status}",
            {
                "accepted": "Приглашение уже использовано.",
                "revoked": "Приглашение отозвано.",
                "expired": "Срок приглашения истёк.",
            }[status],
        )
    return inv


def lookup_invitation(db: Session, token: str) -> dict:
    """Что даёт приглашение — организация, подпись, срок, роли и области словами; без внутренних id."""
    inv = _open_invitation(db, token)
    org = db.get(Organization, inv.organization_id)
    areas, _ = _catalog(db, org.id)
    titles = role_titles()
    return {
        "organization": org.title,
        "label": inv.label,
        "expires_at": iso(inv.expires_at),
        "assignments": [{"role_title": titles[a["role"]], "scope_text": scope_text(a, areas)} for a in inv.assignments],
    }


def _accept(db: Session, inv: Invitation, user: User) -> Membership:
    """Занимает приглашение и создаёт членство с его назначениями; без commit.

    Уже участник — 409 already_member (роли меняют через экран участников, а не повторным приглашением).
    Приглашение занимается одним условным UPDATE: из двух одновременных запросов выигрывает один,
    второй получает 410 (review.md, п. 6).
    """
    existing = db.scalar(
        select(Membership).where(Membership.user_id == user.id, Membership.organization_id == inv.organization_id)
    )
    if existing is not None:
        raise _err(409, "already_member", "Вы уже участник этой организации: роли меняет владелец или администратор.")
    now = utcnow()
    if inv.expires_at <= now:
        raise _err(410, "invitation_expired", "Срок приглашения истёк.")
    claimed = db.execute(
        update(Invitation)
        .where(Invitation.id == inv.id, Invitation.accepted_at.is_(None), Invitation.revoked_at.is_(None))
        .values(accepted_at=now, accepted_by=user.id)
    )
    if claimed.rowcount != 1:  # ссылку уже принял кто-то другой в ту же секунду
        db.rollback()
        raise _err(410, "invitation_accepted", "Приглашение уже использовано.")
    ms = Membership(user_id=user.id, organization_id=inv.organization_id, status="active", revision=1)
    db.add(ms)
    db.flush()
    for a in inv.assignments:
        ms.assignments.append(RoleAssignment(role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]))
    db.add(
        AccessAudit(
            organization_id=inv.organization_id,
            actor_user_id=user.id,
            membership_id=ms.id,
            invitation_id=inv.id,
            action="invitation_accepted",
            after=inv.assignments,
        )
    )
    return ms


def accept_as_user(db: Session, token: str, user: User) -> Membership:
    """Принимает приглашение от имени вошедшего пользователя.

    Учебная учётка без пароля (app/accounts/demo_accounts.py) приглашения не принимает: её сессию получает
    любой посетитель демо, и членство в другой организации открыло бы туда вход без пароля.
    """
    if is_role_switch_account(user):
        raise _err(403, "forbidden", "Учебная учётка не может вступать в другие организации.")
    inv = _open_invitation(db, token, for_update=True)
    ms = _accept(db, inv, user)
    db.commit()
    return ms


def accept_new_account(db: Session, token: str, username: str, display_name: str, password: str) -> tuple[User, str]:
    """Новый сотрудник создаёт личную учётную запись только по действующему приглашению.

    Возвращает (пользователь, токен сессии): после регистрации человек сразу входит. Учётная запись
    и членство создаются в одной транзакции — без принятого приглашения учётка не остаётся.
    """
    inv = _open_invitation(db, token, for_update=True)
    username = username.strip().lower()
    allowed_chars_only = username.replace("_", "").replace(".", "").replace("-", "").isalnum()
    if not username.isascii() or not allowed_chars_only or len(username) > MAX_USERNAME_LENGTH:
        raise _err(422, "invalid_username", "Логин: латинские буквы, цифры, точка, дефис или подчёркивание.")
    if len(password) < MIN_PASSWORD_LENGTH:
        raise _err(422, "weak_password", "Пароль должен быть не короче 8 символов.")
    if not display_name.strip():
        raise _err(422, "required", "Укажите имя.")
    if db.scalar(select(User).where(User.username == username)):
        raise _err(409, "username_taken", "Такой логин уже занят. Если это вы — войдите и примите приглашение.")
    user = User(username=username, display_name=display_name.strip(), password_hash=hash_password(password))
    db.add(user)
    db.flush()
    _accept(db, inv, user)
    db.commit()
    return user, create_session(db, user)
