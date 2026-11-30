"""Экран 17: участники, назначения, блокировка, приглашения (R10, R11, R12, R16)."""

import itertools
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier

from fastapi.testclient import TestClient
from sqlalchemy import event, select

from app.db import session as dbmod
from app.db.models.accounts import Invitation, User

ORG = "/api/v1/organizations/raduga-demo"
_n = itertools.count(1)


def _member(c, username):
    return next(x for x in c.get(f"{ORG}/members").json()["members"] if x["user"]["username"] == username)


def _invite(c, assignments, label=None):
    r = c.post(f"{ORG}/invitations", json={"assignments": assignments, "label": label})
    assert r.status_code == 201, r.text
    return r.json()


def _join(app, token, username=None):
    username = username or f"emp{next(_n)}"
    c = TestClient(app)
    r = c.post(
        "/api/v1/invitations/accept-new",
        json={
            "token": token,
            "username": username,
            "display_name": f"Сотрудник {username}",
            "password": "secret-pass-1",
        },
    )
    assert r.status_code == 200, r.text
    return c, username


OPERATOR_TPA01 = [{"role": "operator", "scope_type": "machine", "scope_ids": ["TPA-01"]}]


def test_list_members_and_abilities(as_user):
    owner = as_user("sergey")
    d = owner.get(f"{ORG}/members").json()
    sergey = _member(owner, "sergey")
    assert [(a["role"], a["scope_text"]) for a in sergey["assignments"]] == [
        ("owner", "Вся организация"),
        ("master", "Пластмассы"),
    ]
    dmitry = _member(owner, "dmitry")
    assert dmitry["assignments"][0]["scope_text"] == "TPA-01"
    assert d["abilities"]["assign_privileged"] is True and d["catalog"]["areas"][0]["machines"] == ["TPA-01", "TPA-02"]
    admin = as_user("alexey").get(f"{ORG}/members").json()["abilities"]
    assert admin["assign_basic"] and not admin["assign_privileged"]
    assert as_user("anna").get(f"{ORG}/members").status_code == 403  # руководитель не управляет участниками


def test_invitation_new_account_and_one_time_use(app_, as_user):
    admin = as_user("alexey")
    inv = _invite(admin, OPERATOR_TPA01, "Новый оператор")
    assert inv["delivery"] == "copy_link" and inv["path"].startswith("/invite/")
    info = TestClient(app_).get("/api/v1/invitations/lookup", params={"token": inv["token"]}).json()
    assert info["organization"] == "Радуга KDR" and info["assignments"][0]["scope_text"] == "TPA-01"
    c, username = _join(app_, inv["token"])
    shifts = c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
    assert {s["machine"] for s in shifts} == {"TPA-01"}
    # повторное использование ссылки — отказ, без нового членства
    again = TestClient(app_).post(
        "/api/v1/invitations/accept-new",
        json={"token": inv["token"], "username": "someone2", "display_name": "X", "password": "secret-pass-1"},
    )
    assert again.status_code == 410 and again.json()["error"]["code"] == "invitation_accepted"
    lst = admin.get(f"{ORG}/invitations").json()["data"]
    assert next(i for i in lst if i["id"] == inv["id"])["status"] == "accepted"


def test_concurrent_registration_preserves_unused_invitation(app_, as_user):
    owner = as_user("sergey")
    invites = [_invite(owner, OPERATOR_TPA01) for _ in range(2)]
    ready = Barrier(2)

    def before_insert(_conn, _cursor, statement, _params, _context, _many):
        if statement.startswith("INSERT INTO users "):
            ready.wait(timeout=10)

    def register(invite):
        with TestClient(app_) as client:
            return client.post(
                "/api/v1/invitations/accept-new",
                json={
                    "token": invite["token"],
                    "username": "same_login",
                    "display_name": "Оператор",
                    "password": "secret-pass-1",
                },
            )

    engine = dbmod.engine()
    event.listen(engine, "before_cursor_execute", before_insert)
    try:
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(register, invites))
    finally:
        event.remove(engine, "before_cursor_execute", before_insert)
    assert sorted(r.status_code for r in responses) == [200, 409]
    index = next(i for i, response in enumerate(responses) if response.status_code == 409)
    assert responses[index].json()["error"]["code"] == "username_taken"
    _join(app_, invites[index]["token"], username="still_invited")


def test_expired_and_revoked_invitations(app_, as_user):
    owner = as_user("sergey")
    expired = _invite(owner, OPERATOR_TPA01)
    s = dbmod.session_factory()()
    row = s.get(Invitation, expired["id"])
    row.expires_at = row.expires_at - timedelta(days=30)
    s.commit()
    s.close()
    r = TestClient(app_).post(
        "/api/v1/invitations/accept-new",
        json={"token": expired["token"], "username": "late1", "display_name": "X", "password": "secret-pass-1"},
    )
    assert r.status_code == 410 and r.json()["error"]["code"] == "invitation_expired"
    revoked = _invite(owner, OPERATOR_TPA01)
    assert owner.post(f"{ORG}/invitations/{revoked['id']}/revoke").status_code == 200
    r = TestClient(app_).post(
        "/api/v1/invitations/accept-new",
        json={"token": revoked["token"], "username": "late2", "display_name": "X", "password": "secret-pass-1"},
    )
    assert r.status_code == 410
    s = dbmod.session_factory()()
    assert s.scalar(select(User).where(User.username.in_(["late1", "late2"]))) is None
    s.close()


def test_admin_cannot_grant_privileged_roles(as_user):
    admin = as_user("alexey")
    me = _member(admin, "alexey")
    r = admin.put(
        f"{ORG}/members/{me['id']}/assignments",
        json={
            "assignments": [*me["assignments"], {"role": "master", "scope_type": "area", "scope_ids": ["plastics"]}],
            "expected_revision": me["revision"],
        },
    )
    assert r.status_code == 403
    r = admin.put(
        f"{ORG}/members/{me['id']}/assignments",
        json={
            "assignments": [{"role": "owner", "scope_type": "organization", "scope_ids": []}],
            "expected_revision": me["revision"],
        },
    )
    assert r.status_code == 403
    assert (
        admin.post(
            f"{ORG}/invitations",
            json={"assignments": [{"role": "manager", "scope_type": "organization", "scope_ids": []}]},
        ).status_code
        == 403
    )
    sergey = _member(admin, "sergey")
    assert admin.post(f"{ORG}/members/{sergey['id']}/disable").status_code == 403  # админ не блокирует владельца


def test_last_owner_and_self_protection(as_user):
    owner = as_user("sergey")
    me = _member(owner, "sergey")
    without_owner = [a for a in me["assignments"] if a["role"] != "owner"]
    r = owner.put(
        f"{ORG}/members/{me['id']}/assignments",
        json={"assignments": without_owner, "expected_revision": me["revision"]},
    )
    assert r.status_code == 409 and r.json()["error"]["code"] == "last_owner"
    assert owner.post(f"{ORG}/members/{me['id']}/disable").status_code == 409
    # Owner и Admin действуют только на всю организацию
    r = owner.put(
        f"{ORG}/members/{me['id']}/assignments",
        json={
            "assignments": [{"role": "owner", "scope_type": "area", "scope_ids": ["plastics"]}],
            "expected_revision": me["revision"],
        },
    )
    assert r.status_code == 422


def test_scope_change_and_disable_apply_on_next_request(app_, as_user):
    owner = as_user("sergey")
    c, username = _join(app_, _invite(owner, OPERATOR_TPA01)["token"])
    assert {s["machine"] for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]} == {"TPA-01"}
    mem = _member(owner, username)
    r = owner.put(
        f"{ORG}/members/{mem['id']}/assignments",
        json={
            "assignments": [{"role": "operator", "scope_type": "machine", "scope_ids": ["TPA-02"]}],
            "expected_revision": mem["revision"],
        },
    )
    assert r.status_code == 200
    assert {s["machine"] for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]} == {"TPA-02"}
    # устаревшая версия — 409, изменение не затёрто
    stale = owner.put(
        f"{ORG}/members/{mem['id']}/assignments",
        json={"assignments": OPERATOR_TPA01, "expected_revision": mem["revision"]},
    )
    assert stale.status_code == 409
    assert owner.post(f"{ORG}/members/{mem['id']}/disable").status_code == 200
    assert (
        c.get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 404
    )  # заблокирован — организация недоступна
    assert c.get("/api/v1/me").json()["organizations"] == []
    assert owner.post(f"{ORG}/members/{mem['id']}/enable").status_code == 200
    assert c.get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 200
    audit = owner.get(f"{ORG}/members/{mem['id']}/audit").json()["data"]
    assert [a["action"] for a in audit][:3] == ["member_enabled", "member_disabled", "assignments_changed"]
    assert audit[-1]["action"] == "invitation_accepted"


def test_owner_grants_privileged_with_separate_scopes(app_, as_user):
    owner = as_user("sergey")
    c, username = _join(
        app_, _invite(owner, [{"role": "viewer", "scope_type": "area", "scope_ids": ["plastics"]}])["token"]
    )
    mem = _member(owner, username)
    target = [
        {"role": "master", "scope_type": "machine", "scope_ids": ["TPA-02"]},
        {"role": "viewer", "scope_type": "organization", "scope_ids": []},
    ]
    assert (
        owner.put(
            f"{ORG}/members/{mem['id']}/assignments", json={"assignments": target, "expected_revision": mem["revision"]}
        ).status_code
        == 200
    )
    caps = c.get(f"{ORG}/capabilities").json()["permissions"]
    assert caps["decisions.confirm"]["machines"] == ["TPA-02"]  # мастер только на TPA-02
    assert caps["production.read"]["machines"] == ["TPA-01", "TPA-02"]  # чтение шире за счёт наблюдателя
    assert caps["demos.use"]["any"]  # учебный тур доступен любой роли (permissions.json)
    dup = owner.put(
        f"{ORG}/members/{mem['id']}/assignments",
        json={"assignments": [target[0], target[0]], "expected_revision": mem["revision"] + 1},
    )
    assert dup.status_code == 422


def test_two_edits_to_the_same_revision_apply_once(app_, as_user):
    """Два администратора открыли одну ревизию. Победитель меняет роль и оставляет одну запись аудита."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    clients = [as_user("sergey"), as_user("alexey")]
    _, username = _join(app_, _invite(clients[0], OPERATOR_TPA01)["token"])
    member = _member(clients[0], username)
    gate = Barrier(2)

    def change(index):
        gate.wait(timeout=5)
        return clients[index].put(
            f"{ORG}/members/{member['id']}/assignments",
            json={
                "expected_revision": member["revision"],
                "assignments": [{"role": ["viewer", "analyst"][index], "scope_type": "organization"}],
            },
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(change, (0, 1)))
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert next(r for r in responses if r.status_code == 409).json()["error"]["code"] == "version_conflict"
    assert _member(clients[0], username)["revision"] == member["revision"] + 1
    audit = clients[0].get(f"{ORG}/members/{member['id']}/audit").json()["data"]
    assert [entry["action"] for entry in audit].count("assignments_changed") == 1


def test_registration_username_uses_latin_characters(app_, as_user):
    inv = _invite(as_user("alexey"), OPERATOR_TPA01)
    response = TestClient(app_).post(
        "/api/v1/invitations/accept-new",
        json={"token": inv["token"], "username": "оператор", "display_name": "Оператор", "password": "test-pass"},
    )
    assert response.status_code == 422 and response.json()["error"]["code"] == "invalid_username"
    assert TestClient(app_).get("/api/v1/invitations/lookup", params={"token": inv["token"]}).status_code == 200
