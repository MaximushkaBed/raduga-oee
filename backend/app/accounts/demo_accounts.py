"""Учебный переключатель «мастер / руководитель / администратор» без пароля — только при DEMO_MODE=on (просьба жюри).

Границы, на которых держится безопасность:
- маршрут существует для клиента только при включённом DEMO_MODE; выключен или не задан — 404;
- вход возможен лишь в заранее зафиксированные учётки (ROLE_SWITCH_ACCOUNTS) отдельной учебной
  организации ROLE_SWITCH_ORG; логин, организацию и роль из запроса не берём — только ключ «master»/«manager»/«admin»;
- учётки создаёт только явная seed-команда при DEMO_MODE=on (app.demo.seed); на обычном старте их нет;
- у учёток нет пароля: хеш — маркер NO_PASSWORD_HASH, который не проходит verify_password, поэтому
  войти через /auth/login нельзя, а чужую учётку с паролем (рабочую) переключатель не примет;
- перед выдачей сессии назначения сверяются с эталоном учебного профиля и при
  расхождении внутри учебной организации восстанавливаются; членство вне неё, владелец в учебной
  организации или чужая учётка с тем же логином — отказ без выдачи сессии (fail closed);
- сессия и cookie — штатные (create_session / drop_session из auth.py); токен не возвращается в теле
  и не пишется в логи.

SPEC.md запрещает рабочий переключатель «стать любой ролью»: здесь роли не добавляются к чужому
членству, а учебная организация отделена от штатной raduga-demo, чтобы безпарольные правки
(решения мастера, приглашения администратора) не меняли приёмочный путь.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.db.crud import accounts as accounts_crud
from app.db.models.accounts import Membership, Organization, RoleAssignment, User

# Постоянный ID отличает созданный seed учебный стенд от организации с таким же адресом.
ROLE_SWITCH_ORG_ID = "6aa6cf8a-8749-4509-a77a-4e5063784c02"
ROLE_SWITCH_ORG = "raduga-demo-roles"
ROLE_SWITCH_ORG_TITLE = "Радуга KDR · учебные роли"
# Значения DEMO_MODE, которые включают переключатель; всё остальное (в том числе пусто) — выключено.
DEMO_MODE_ON = {"on", "true", "1", "yes"}
# Не формат pbkdf2_sha256$итерации$соль$хеш: verify_password на нём всегда даёт False, а hash_password
# такого значения не выдаёт — по нему отличаем учётку переключателя от любой учётки с паролем.
NO_PASSWORD_HASH = "demo-role-switch$no-password"


@dataclass(frozen=True)
class FixedAccount:
    """Эталон учебного профиля: роли и область, общая для этих назначений."""

    username: str
    display_name: str
    roles: tuple[str, ...]
    scope_type: str
    scope_ids: tuple[str, ...]

    def assignments(self) -> list[dict]:
        """Эталонные назначения в том же виде, что members._assignments (для сравнения и аудита)."""
        return [
            {"role": role, "scope_type": self.scope_type, "scope_ids": sorted(self.scope_ids)}
            for role in sorted(self.roles)
        ]


# Роли учебного стенда дают тот же доступ, что и отдельные назначения в рабочей организации.
ROLE_SWITCH_ACCOUNTS: dict[str, FixedAccount] = {
    "master": FixedAccount("demo-master", "Учебный мастер", ("master",), "area", ("plastics",)),
    "manager": FixedAccount("demo-manager", "Учебный руководитель", ("manager",), "organization", ()),
    "admin": FixedAccount("demo-admin", "Учебный администратор", ("admin",), "organization", ()),
}


def demo_mode_enabled() -> bool:
    """Включён ли DEMO_MODE; читается при каждом вызове, чтобы выключение действовало без перезапуска кода."""
    return (os.environ.get("DEMO_MODE") or "").strip().lower() in DEMO_MODE_ON


def is_role_switch_account(user: User) -> bool:
    """Учётка переключателя (без пароля) — её членство нельзя расширять за пределы учебной организации."""
    return user.password_hash == NO_PASSWORD_HASH


class RoleSwitchUnavailable(Exception):
    """Учебная учётка не создана или изменена так, что выдать сессию безопасно нельзя."""

    def __init__(self, code: str, message: str):
        super().__init__(code)
        self.code = code
        self.message = message


def _snapshot(ms: Membership) -> list[dict]:
    return sorted(
        ({"role": a.role, "scope_type": a.scope_type, "scope_ids": sorted(a.scope_ids or [])} for a in ms.assignments),
        key=lambda a: (a["role"], a["scope_type"]),
    )


def session_access_matches(db: Session, user: User) -> bool:
    """Проверка уже выданной учебной сессии после смены режима, роли или организации."""
    if not demo_mode_enabled():
        return False
    account = next((entry for entry in ROLE_SWITCH_ACCOUNTS.values() if entry.username == user.username), None)
    if account is None:
        return False
    memberships = accounts_crud.memberships_for_user(db, user.id)
    if len(memberships) != 1:
        return False
    ms = memberships[0]
    org = accounts_crud.get_organization(db, ms.organization_id)
    return bool(
        org
        and org.id == ROLE_SWITCH_ORG_ID
        and org.slug == ROLE_SWITCH_ORG
        and ms.status == "active"
        and _snapshot(ms) == account.assignments()
    )


def check_isolated_org(db: Session, org: Organization) -> None:
    """В учебной организации не должно быть владельца: его нет в эталоне, а выдать его могут только владельцы.

    Владелец означает, что slug занят настоящей организацией, — тогда переключатель туда не пускает.
    """
    if org.id != ROLE_SWITCH_ORG_ID:
        raise RoleSwitchUnavailable("demo_unavailable", "Адрес учебной организации уже занят.")
    for ms in accounts_crud.memberships_for_org(db, org.id):
        if any(a.role == "owner" for a in ms.assignments):
            raise RoleSwitchUnavailable("demo_unavailable", "Учебная организация занята: переключатель отключён.")


def enforce_fixed_access(db: Session, org: Organization, user: User, account: FixedAccount) -> Membership:
    """Приводит членство учётки к эталону и возвращает его; без commit.

    Отказ, если учётка не наша (есть пароль), отключена или состоит в другой организации: чужие данные
    не трогаем и сессию в таком состоянии не выдаём. Расхождение внутри учебной организации (например,
    учебный администратор добавил мастеру базовую роль) исправляется с записью в access_audit.
    """
    if not is_role_switch_account(user) or not user.is_active:
        raise RoleSwitchUnavailable("demo_unavailable", "Учебная учётка недоступна.")
    foreign = accounts_crud.other_membership_id(db, user.id, org.id)
    if foreign is not None:
        raise RoleSwitchUnavailable("demo_unavailable", "Учебная учётка недоступна.")
    ms = accounts_crud.membership_for_user(db, user.id, org.id)
    if ms is None:
        ms = accounts_crud.create_membership(db, user_id=user.id, organization_id=org.id, status="active", revision=0)
        db.flush()
    before = {"status": ms.status, "assignments": _snapshot(ms)}
    expected = account.assignments()
    if before == {"status": "active", "assignments": expected}:
        return ms
    ms.assignments.clear()
    db.flush()  # старые строки удаляются до вставки эталонных в той же транзакции
    ms.assignments.extend(RoleAssignment(**assignment) for assignment in expected)
    ms.status = "active"
    ms.revision += 1
    accounts_crud.create_access_audit(
        db,
        organization_id=org.id,
        actor_user_id=None,  # системное восстановление эталона, а не действие участника
        membership_id=ms.id,
        action="assignments_changed",
        before=before,
        after={"status": "active", "assignments": expected},
    )
    db.flush()
    return ms


def resolve_account(db: Session, role: str) -> User:
    """Учётка переключателя для роли с проверенным эталонным доступом; без commit.

    Не создаёт ни организацию, ни учётки: их заводит только seed-команда (app.demo.seed).
    """
    account = ROLE_SWITCH_ACCOUNTS[role]
    org = accounts_crud.lock_organization_by_slug(db, ROLE_SWITCH_ORG)
    user = accounts_crud.user_by_name(db, account.username)
    if org is None or user is None:
        raise RoleSwitchUnavailable(
            "demo_not_ready", "Учебные роли не подготовлены: выполните seed-команду демо при DEMO_MODE=on."
        )
    check_isolated_org(db, org)
    enforce_fixed_access(db, org, user, account)
    return user
