"""Личные учётные записи, cookie-сессии и серверная проверка прав по области.

Матрица разрешений — spec/contracts/permissions.json. Разрешение вычисляется для конкретного действия
и станка: объединяются области только тех назначений, которые дают это разрешение.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from dataclasses import dataclass
from datetime import timedelta
from functools import lru_cache

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import models as m
from .config import REPO_DIR, get_settings
from .db import get_db, utcnow

COOKIE = "raduga_session"
PBKDF2_ROUNDS = 240_000


@lru_cache
def permission_matrix() -> dict[str, set[str]]:
    data = json.loads((REPO_DIR / "spec" / "contracts" / "permissions.json").read_text(encoding="utf-8"))
    return {perm: set(v["roles"]) for perm, v in data["permissions"].items()}


@lru_cache
def role_titles() -> dict[str, str]:
    data = json.loads((REPO_DIR / "spec" / "contracts" / "permissions.json").read_text(encoding="utf-8"))
    return {k: v["title"] for k, v in data["roles"].items()}


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), PBKDF2_ROUNDS).hex()
    return f"pbkdf2_sha256${PBKDF2_ROUNDS}${salt}${digest}"


def verify_password(password: str, stored: str) -> bool:
    try:
        _, rounds, salt, digest = stored.split("$")
    except ValueError:
        return False
    calc = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(rounds)).hex()
    return hmac.compare_digest(calc, digest)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(db: Session, user: m.User) -> str:
    token = secrets.token_urlsafe(32)
    db.add(
        m.AuthSession(
            token_hash=_token_hash(token),
            user_id=user.id,
            expires_at=utcnow() + timedelta(days=get_settings().session_days),
        )
    )
    db.commit()
    return token


def drop_session(db: Session, token: str | None) -> None:
    if not token:
        return
    s = db.get(m.AuthSession, _token_hash(token))
    if s:
        db.delete(s)
        db.commit()


def current_user(request: Request, db: Session = Depends(get_db)) -> m.User:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Войдите в систему."})
    s = db.get(m.AuthSession, _token_hash(token))
    if s is None or s.expires_at < utcnow():
        raise HTTPException(401, {"code": "session_expired", "message": "Сессия истекла. Войдите снова."})
    user = db.get(m.User, s.user_id)
    if user is None or not user.is_active:
        raise HTTPException(401, {"code": "unauthenticated", "message": "Учётная запись недоступна."})
    return user


@dataclass
class Grant:
    role: str
    scope_type: str
    scope_ids: list[str]


@dataclass
class OrgContext:
    """Проверенный контекст запроса: пользователь, организация и его действующие назначения в ней."""

    user: m.User
    org: m.Organization
    grants: list[Grant]
    machine_area: dict[str, str]  # machine external_id -> area slug

    @property
    def roles(self) -> set[str]:
        return {g.role for g in self.grants}

    def _covers(self, g: Grant, machine_external_id: str | None) -> bool:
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
        allowed = permission_matrix().get(permission, set())
        return any(g.role in allowed and self._covers(g, machine_external_id) for g in self.grants)

    def can_any(self, permission: str) -> bool:
        """Есть ли разрешение хоть на какую-то область (для показа раздела)."""
        allowed = permission_matrix().get(permission, set())
        return any(g.role in allowed for g in self.grants)

    def machines_with(self, permission: str) -> set[str]:
        return {mx for mx in self.machine_area if self.can(permission, mx)}

    def require(self, permission: str, machine_external_id: str | None = None) -> None:
        if not self.can(permission, machine_external_id):
            raise HTTPException(403, {"code": "forbidden", "message": "Недостаточно прав для этого действия."})


def org_context(org_slug: str, user: m.User = Depends(current_user), db: Session = Depends(get_db)) -> OrgContext:
    org = db.scalar(select(m.Organization).where(m.Organization.slug == org_slug))
    membership = None
    if org is not None:
        membership = db.scalar(
            select(m.Membership).where(
                m.Membership.user_id == user.id, m.Membership.organization_id == org.id, m.Membership.status == "active"
            )
        )
    if org is None or membership is None:
        # Одинаковый ответ для чужой и несуществующей организации: не раскрываем факт существования.
        raise HTTPException(404, {"code": "not_found", "message": "Организация не найдена."})
    areas = {a.id: a.slug for a in db.scalars(select(m.Area).where(m.Area.organization_id == org.id))}
    machine_area = {
        mc.external_id: areas[mc.area_id]
        for mc in db.scalars(select(m.Machine).where(m.Machine.organization_id == org.id))
    }
    grants = [Grant(a.role, a.scope_type, list(a.scope_ids or [])) for a in membership.assignments]
    return OrgContext(user=user, org=org, grants=grants, machine_area=machine_area)
