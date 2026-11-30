"""Учебный переключатель мастер / администратор: POST /api/v1/demo/session только при DEMO_MODE=on."""

import os

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.accounts import demo_accounts
from app.accounts.auth import COOKIE, hash_password, verify_password
from app.db import session as dbmod
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.demo.seed import seed_role_switch

PASSWORD = os.environ["DEMO_PASSWORD"]  # задаёт conftest

URL = "/api/v1/demo/session"
ROLES_ORG = f"/api/v1/organizations/{demo_accounts.ROLE_SWITCH_ORG}"


def _db():
    return dbmod.session_factory()()


def _user(db, username):
    return db.scalar(select(User).where(User.username == username))


def _switch(c: TestClient, role: str):
    return c.post(URL, json={"role": role})


def _caps(c):
    r = c.get(f"{ROLES_ORG}/capabilities")
    assert r.status_code == 200, r.text
    return r.json()


def test_off_by_default_404_and_no_accounts(app_, monkeypatch):
    """Без DEMO_MODE маршрута нет: 404 до разбора тела, учёток и организации на обычном старте нет."""
    c = TestClient(app_)
    for value in (None, "", "off", "false", "0"):
        if value is None:
            monkeypatch.delenv("DEMO_MODE", raising=False)
        else:
            monkeypatch.setenv("DEMO_MODE", value)
        for kwargs in ({"json": {"role": "master"}}, {"json": {"role": "admin"}}, {"content": b"{not json"}, {}):
            r = c.post(URL, **kwargs)
            assert r.status_code == 404, (value, kwargs, r.text)
            assert COOKIE not in r.cookies
        with pytest.raises(RuntimeError):
            seed_role_switch()
    db = _db()
    try:
        assert db.scalar(select(Organization).where(Organization.slug == demo_accounts.ROLE_SWITCH_ORG)) is None
        for account in demo_accounts.ROLE_SWITCH_ACCOUNTS.values():
            assert _user(db, account.username) is None
    finally:
        db.close()
    # включён, но пара не создана seed-командой: сам маршрут учёток не заводит
    monkeypatch.setenv("DEMO_MODE", "on")
    r = _switch(c, "master")
    assert r.status_code == 503 and r.json()["error"]["code"] == "demo_not_ready"
    assert COOKIE not in r.cookies


@pytest.fixture
def demo_on(monkeypatch):
    monkeypatch.setenv("DEMO_MODE", "on")
    seed_role_switch()  # повторный вызов идемпотентен
    yield


def test_seed_keeps_standard_demo_untouched(demo_on):
    db = _db()
    try:
        sergey = _user(db, "sergey")
        assert verify_password(PASSWORD, sergey.password_hash)  # штатная учётка и её пароль на месте
        org = db.scalar(select(Organization).where(Organization.slug == demo_accounts.ROLE_SWITCH_ORG))
        members = db.scalars(select(Membership).where(Membership.organization_id == org.id)).all()
        assert {db.get(User, m.user_id).username for m in members} == {"demo-master", "demo-manager", "demo-admin"}
        for account in demo_accounts.ROLE_SWITCH_ACCOUNTS.values():
            user = _user(db, account.username)
            # пароля нет: вход через /auth/login невозможен ни с каким значением
            assert user.password_hash == demo_accounts.NO_PASSWORD_HASH
            for guess in (PASSWORD, "", demo_accounts.NO_PASSWORD_HASH, "no-password"):
                assert not verify_password(guess, user.password_hash)
    finally:
        db.close()


def test_password_login_impossible(app_, demo_on):
    c = TestClient(app_)
    for username in ("demo-master", "demo-manager", "demo-admin"):
        for password in (PASSWORD, "", "no-password"):
            r = c.post("/api/v1/auth/login", json={"username": username, "password": password})
            assert r.status_code == 401


@pytest.mark.parametrize(
    "kwargs",
    [
        {"json": {"role": "owner"}},
        {"json": {"role": "viewer"}},
        {"json": {"role": "master", "username": "sergey"}},
        {"json": {"role": "admin", "organization": "raduga-demo"}},
        {"json": {}},
        {"json": ["master"]},
        {"content": b'{"role": "master"}', "headers": {"content-type": "text/plain"}},
        {"content": b"{not json", "headers": {"content-type": "application/json"}},
    ],
)
def test_only_fixed_role_key_accepted(app_, demo_on, kwargs):
    r = TestClient(app_).post(URL, **kwargs)
    assert r.status_code == 422, r.text
    assert COOKIE not in r.cookies


def test_master_then_admin_real_rights(app_, demo_on, capsys):
    c = TestClient(app_)
    r = _switch(c, "master")
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "role": "master", "organization": demo_accounts.ROLE_SWITCH_ORG}
    master_token = c.cookies.get(COOKIE)
    assert master_token and master_token not in r.text  # токен только в cookie

    me = c.get("/api/v1/me").json()
    assert me["user"]["username"] == "demo-master"
    assert [o["slug"] for o in me["organizations"]] == [demo_accounts.ROLE_SWITCH_ORG]
    assert [(a["role"], a["scope_type"], a["scope_ids"]) for a in me["organizations"][0]["assignments"]] == [
        ("master", "area", ["plastics"])
    ]
    caps = _caps(c)
    assert caps["roles"] == ["master"]
    assert caps["permissions"]["decisions.confirm"] == {"any": True, "machines": ["TPA-01", "TPA-02"]}
    assert caps["permissions"]["org.members.read"]["any"] is False
    assert c.get(f"{ROLES_ORG}/shifts?source=training-01").status_code == 200
    assert c.get(f"{ROLES_ORG}/members").status_code == 403
    # изоляция: ни штатная демо-организация, ни чужая компания не видны
    assert c.get("/api/v1/organizations/raduga-demo/shifts?source=training-01").status_code == 404
    assert c.get("/api/v1/organizations/org-b/capabilities").status_code == 404

    # повтор = штатный выход прежней сессии и новая сессия
    r = _switch(c, "admin")
    assert r.status_code == 200, r.text
    admin_token = c.cookies.get(COOKIE)
    assert admin_token and admin_token != master_token
    stale = TestClient(app_, cookies={COOKIE: master_token})
    assert stale.get("/api/v1/me").status_code == 401

    me = c.get("/api/v1/me").json()
    assert me["user"]["username"] == "demo-admin"
    assert {(a["role"], a["scope_type"]) for a in me["organizations"][0]["assignments"]} == {
        ("admin", "organization"),
    }
    caps = _caps(c)
    assert set(caps["roles"]) == {"admin"}
    assert caps["permissions"]["org.members.read"]["any"] is True
    assert caps["permissions"]["production.read"] == {"any": False, "machines": []}
    assert caps["permissions"]["decisions.confirm"]["any"] is False
    assert c.get(f"{ROLES_ORG}/members").status_code == 200
    assert c.get(f"{ROLES_ORG}/shifts?source=training-01").status_code == 403
    assert c.get("/api/v1/organizations/raduga-demo/shifts?source=training-01").status_code == 404
    assert c.get("/api/v1/organizations/raduga-demo/members").status_code == 404

    # выход — обычный /auth/logout
    assert c.post("/api/v1/auth/logout").status_code == 200
    assert TestClient(app_, cookies={COOKIE: admin_token}).get("/api/v1/me").status_code == 401

    out = capsys.readouterr()
    for token in (master_token, admin_token):
        assert token not in out.out and token not in out.err


def test_existing_demo_admin_loses_production_grant_on_next_login(app_, demo_on):
    """Прежний профиль обновляется при входе; повторный вход не создаёт ещё одну ревизию."""
    with _db() as db:
        user = _user(db, "demo-admin")
        member = db.scalars(select(Membership).where(Membership.user_id == user.id)).one()
        member.assignments.append(RoleAssignment(role="manager", scope_type="organization", scope_ids=[]))
        revision = member.revision
        member_id = member.id
        db.commit()

    browser = TestClient(app_)
    for _ in range(2):
        assert _switch(browser, "admin").status_code == 200
        assert _caps(browser)["roles"] == ["admin"]
    with _db() as db:
        assert db.get(Membership, member_id).revision == revision + 1


def test_admin_cannot_escalate_and_drift_is_restored(app_, demo_on):
    """Учебный администратор не выдаёт себе роли; добавленная мастеру роль снимается при следующем входе."""
    admin = TestClient(app_)
    assert _switch(admin, "admin").status_code == 200
    members = admin.get(f"{ROLES_ORG}/members").json()["members"]
    by_name = {m["user"]["username"]: m for m in members}
    me, master = by_name["demo-admin"], by_name["demo-master"]
    r = admin.put(
        f"{ROLES_ORG}/members/{me['id']}/assignments",
        json={
            "assignments": [{"role": "owner", "scope_type": "organization", "scope_ids": []}],
            "expected_revision": me["revision"],
        },
    )
    assert r.status_code == 403
    r = admin.put(
        f"{ROLES_ORG}/members/{master['id']}/assignments",
        json={
            "assignments": [
                {"role": "master", "scope_type": "area", "scope_ids": ["plastics"]},
                {"role": "viewer", "scope_type": "organization", "scope_ids": []},
            ],
            "expected_revision": master["revision"],
        },
    )
    assert r.status_code == 200, r.text

    c = TestClient(app_)
    assert _switch(c, "master").status_code == 200
    assert _caps(c)["roles"] == ["master"]
    assert _caps(c)["permissions"]["production.read"]["machines"] == ["TPA-01", "TPA-02"]


def test_demo_account_cannot_join_other_org(app_, demo_on, as_user):
    owner = as_user("sergey")
    r = owner.post(
        "/api/v1/organizations/raduga-demo/invitations",
        json={"assignments": [{"role": "viewer", "scope_type": "organization", "scope_ids": []}]},
    )
    assert r.status_code == 201, r.text
    c = TestClient(app_)
    assert _switch(c, "admin").status_code == 200
    r = c.post("/api/v1/invitations/accept", json={"token": r.json()["token"]})
    assert r.status_code == 403
    assert c.get("/api/v1/organizations/raduga-demo/members").status_code == 404


def test_fail_closed_on_foreign_membership(app_, demo_on):
    db = _db()
    org_b = db.scalar(select(Organization).where(Organization.slug == "org-b"))
    user = _user(db, "demo-admin")
    ms = Membership(user_id=user.id, organization_id=org_b.id, status="disabled")
    db.add(ms)
    db.commit()
    try:
        r = _switch(TestClient(app_), "admin")
        assert r.status_code == 409 and r.json()["error"]["code"] == "demo_unavailable"
        assert COOKIE not in r.cookies
    finally:
        db.delete(ms)
        db.commit()
        db.close()


def test_fail_closed_when_org_has_owner(app_, demo_on):
    db = _db()
    org = db.scalar(select(Organization).where(Organization.slug == demo_accounts.ROLE_SWITCH_ORG))
    intruder = User(username="roles-owner", display_name="Владелец", password_hash=hash_password(PASSWORD))
    db.add(intruder)
    db.flush()
    ms = Membership(user_id=intruder.id, organization_id=org.id)
    db.add(ms)
    db.flush()
    db.add(RoleAssignment(membership_id=ms.id, role="owner", scope_type="organization", scope_ids=[]))
    db.commit()
    try:
        for role in ("master", "manager", "admin"):
            r = _switch(TestClient(app_), role)
            assert r.status_code == 409, r.text
            assert COOKIE not in r.cookies
        with pytest.raises(SystemExit):
            seed_role_switch()
    finally:
        db.delete(ms)
        db.flush()
        db.delete(intruder)
        db.commit()
        db.close()


def test_production_account_never_taken_over(app_, demo_on, monkeypatch):
    """Учётку с паролем (в том числе штатного владельца) переключатель не выдаёт и seed не перехватывает."""
    db = _db()
    sergey = _user(db, "sergey")
    hash_before = sergey.password_hash
    memberships_before = db.scalars(select(Membership.id).where(Membership.user_id == sergey.id)).all()
    db.close()
    monkeypatch.setitem(
        demo_accounts.ROLE_SWITCH_ACCOUNTS,
        "master",
        demo_accounts.FixedAccount("sergey", "Сергей Волков", ("master",), "area", ("plastics",)),
    )
    r = _switch(TestClient(app_), "master")
    assert r.status_code == 409 and COOKIE not in r.cookies
    with pytest.raises(SystemExit):
        seed_role_switch()
    db = _db()
    try:
        sergey = _user(db, "sergey")
        assert sergey.password_hash == hash_before
        assert db.scalars(select(Membership.id).where(Membership.user_id == sergey.id)).all() == memberships_before
    finally:
        db.close()


def test_turning_demo_mode_off_closes_route(app_, demo_on, monkeypatch):
    browser = TestClient(app_)
    assert _switch(browser, "master").status_code == 200
    monkeypatch.setenv("DEMO_MODE", "off")
    assert _switch(browser, "master").status_code == 404
    assert browser.get("/api/v1/me").status_code == 401


def test_seed_refuses_existing_org_with_reserved_slug(app_, demo_on, monkeypatch):
    """У организации без владельца тоже могут быть рабочие данные. Одного совпадения slug недостаточно."""
    monkeypatch.setattr(demo_accounts, "ROLE_SWITCH_ORG", "existing-plant")
    with _db() as db:
        org = Organization(slug="existing-plant", title="Действующий завод")
        db.add(org)
        db.commit()
        try:
            with pytest.raises(SystemExit):
                seed_role_switch()
            assert _switch(TestClient(app_), "master").status_code == 409
            assert db.scalar(select(Membership.id).where(Membership.organization_id == org.id)) is None
        finally:
            db.delete(org)
            db.commit()


def test_manager_switch_opens_production_only_in_demo_org(app_, demo_on):
    """Руководитель получает реальные отчёты стенда и собственную сессию при смене роли."""
    browser = TestClient(app_)
    _switch(browser, "admin").raise_for_status()
    old_token = browser.cookies.get(COOKIE)
    _switch(browser, "manager").raise_for_status()
    assert TestClient(app_, cookies={COOKIE: old_token}).get("/api/v1/me").status_code == 401
    assert _caps(browser)["roles"] == ["manager"]
    assert browser.get(f"{ROLES_ORG}/overview", params={"source": "training-01"}).status_code == 200
    assert browser.get(f"{ROLES_ORG}/members").status_code == 403
    assert not _caps(browser)["permissions"]["decisions.confirm"]["any"]
    assert (
        browser.get("/api/v1/organizations/raduga-demo/overview", params={"source": "training-01"}).status_code == 404
    )
