"""Личные учётные записи, cookie-сессии и серверная проверка прав по области.

Отвечает за:
- хеширование паролей (PBKDF2-SHA256) и сессии: в cookie — случайный токен, в БД — только его SHA-256;
- OrgContext — проверенный контекст запроса (пользователь, организация, назначения), который строится
  заново на каждый запрос, поэтому сужение области действует уже со следующего запроса;
- ответ на вопрос «можно ли это действие для этого станка» (OrgContext.can).

Матрица «разрешение → роли» — spec/contracts/permissions.json, запрет по умолчанию. Разрешение
вычисляется для конкретного действия и станка: объединяются области только тех назначений, которые
дают это разрешение: у «мастера на TPA-02 и наблюдателя на всю компанию» чтение есть везде,
а подтверждение причин — только на TPA-02.
Чужая или несуществующая организация и неактивное членство — одинаковый 404.
См. spec/docs/roles_and_permissions.md.

Что модуль намеренно НЕ делает: не управляет участниками и назначениями (это members.py), не ограничивает
число попыток входа и не выдаёт CSRF-токен — защита держится на httpOnly-cookie с SameSite=Lax
(компромисс описан в ADR-0007 и specs/backend/architecture.md).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta
from functools import lru_cache

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.core.config import CONTRACTS_DIR, get_settings
from app.db.models.accounts import AuthSession, Membership, Organization, User
from app.db.models.equipment import Area, Machine
from app.db.session import get_db
from app.db.types import utcnow
from app.demo.role_switch import is_role_switch_account, session_access_matches

COOKIE = "raduga_session"
# Число итераций PBKDF2: замедляет перебор украденных хешей; хранится в самом хеше, поэтому
# увеличение не ломает уже сохранённые пароли.
PBKDF2_ROUNDS = 240_000
SALT_BYTES = 16
SESSION_TOKEN_BYTES = 32
SECONDS_PER_DAY = 86400


def _permissions_file() -> dict:
    return json.loads((CONTRACTS_DIR / "permissions.json").read_text(encoding="utf-8"))


@lru_cache
def permission_matrix() -> dict[str, set[str]]:
    """Матрица из permissions.json: разрешение → множество ролей, которым оно дано."""
    data = _permissions_file()
    return {perm: set(v["roles"]) for perm, v in data["permissions"].items()}


@lru_cache
def role_titles() -> dict[str, str]:
    """Роль → русское название для интерфейса."""
    data = _permissions_file()
    return {k: v["title"] for k, v in data["roles"].items()}


def hash_password(password: str) -> str:
    """Хеш пароля в формате «pbkdf2_sha256$итерации$соль$хеш» со случайной солью."""
    salt = secrets.token_hex(SALT_BYTES)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), PBKDF2_ROUNDS).hex()
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    """Проверка пароля по сохранённому хешу; повреждённая запись даёт False, а не исключение."""
    try:
        _, rounds, salt, digest = stored.split("$")
    except ValueError:
        return False
    candidate = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds)).hex()
    # сравнение за постоянное время: по задержке ответа нельзя подобрать хеш
    return hmac.compare_digest(candidate, digest)


def _token_hash(token: str) -> str:
    """SHA-256 токена: утечка таблицы сессий или приглашений не даёт рабочих токенов."""
    return hashlib.sha256(token.encode()).hexdigest()


def set_session_cookie(response: Response, token: str) -> None:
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


def create_session(db: Session, user: User, *, replace_token: str | None = None) -> str:
    """Создаёт сессию на SESSION_DAYS дней и возвращает токен для cookie (в БД сохраняется только хеш)."""
    if replace_token:
        # При смене роли прежняя сессия закрывается в той же транзакции, что и выдача новой.
        db.execute(delete(AuthSession).where(AuthSession.token_hash == _token_hash(replace_token)))
    token = secrets.token_urlsafe(SESSION_TOKEN_BYTES)
    db.add(
        AuthSession(
            token_hash=_token_hash(token),
            user_id=user.id,
            expires_at=utcnow() + timedelta(days=get_settings().session_days),
        )
    )
    db.commit()
    return token


def drop_session(db: Session, token: str | None) -> None:
    """Удаляет сессию по токену из cookie; отсутствующий или неизвестный токен — не ошибка."""
    if not token:
        return
    session = db.get(AuthSession, _token_hash(token))
    if session:
        db.delete(session)
        db.commit()


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    """Зависимость FastAPI: пользователь по cookie сессии.

    401 unauthenticated — нет cookie или учётка отключена; 401 session_expired — сессия неизвестна или истекла.
    """
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Войдите в систему."})
    session = db.get(AuthSession, _token_hash(token))
    if session is None or session.expires_at < utcnow():
        raise HTTPException(401, {"code": "session_expired", "message": "Сессия истекла. Войдите снова."})
    user = db.get(User, session.user_id)
    if user is None or not user.is_active:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Учётная запись недоступна."})
    if is_role_switch_account(user) and not session_access_matches(db, user):
        raise HTTPException(401, {"code": "session_expired", "message": "Учебная сессия недоступна."})
    return user


@dataclass
class Grant:
    """Одно назначение роли: роль и область (organization / area / machine) со списком slug или станков."""

    role: str
    scope_type: str
    scope_ids: list[str]


@dataclass
class OrgContext:
    """Проверенный контекст запроса: пользователь, организация и его действующие назначения в ней.

    Строится в org_context на каждый запрос; кешировать между запросами нельзя — иначе снятая роль
    продолжала бы действовать.
    """

    user: User
    org: Organization
    grants: list[Grant]
    machine_area: dict[str, str]  # external_id станка → slug участка; заодно список всех станков организации

    @property
    def roles(self) -> set[str]:
        """Все роли пользователя в организации (без учёта областей)."""
        return {g.role for g in self.grants}

    def _covers(self, g: Grant, machine_external_id: str | None) -> bool:
        """Покрывает ли область назначения станок; действие без станка покрывает только область «организация»."""
        if g.scope_type == "organization":
            return True
        if machine_external_id is None:
            return False
        if g.scope_type == "machine":
            return machine_external_id in g.scope_ids
        if g.scope_type == "area":
            return self.machine_area.get(machine_external_id) in g.scope_ids
        return False

    def can(self, permission: str, machine_external_id: str | None = None) -> bool:
        """Есть ли разрешение для станка: нужно одно назначение, которое и даёт разрешение, и покрывает станок.

        Неизвестное разрешение запрещено (запрет по умолчанию).
        """
        allowed = permission_matrix().get(permission, set())
        return any(g.role in allowed and self._covers(g, machine_external_id) for g in self.grants)

    def can_any(self, permission: str) -> bool:
        """Есть ли разрешение хоть на какую-то область — только для показа раздела, не для доступа к объекту."""
        allowed = permission_matrix().get(permission, set())
        return any(g.role in allowed for g in self.grants)

    def machines_with(self, permission: str) -> set[str]:
        """Станки организации (external_id), для которых есть разрешение, — для фильтрации списков."""
        return {mx for mx in self.machine_area if self.can(permission, mx)}

    def require(self, permission: str, machine_external_id: str | None = None) -> None:
        """403 forbidden, если разрешения нет. Вызывается, когда объект уже виден пользователю."""
        if not self.can(permission, machine_external_id):
            raise HTTPException(403, {"code": "forbidden", "message": "Недостаточно прав для этого действия."})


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
