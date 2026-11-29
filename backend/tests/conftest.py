import os
import sys
import tempfile
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

_tmp = tempfile.mkdtemp(prefix="raduga-test-")
os.environ["DATABASE_URL"] = os.environ.get("TEST_DATABASE_URL", f"sqlite:///{Path(_tmp, 'test.db').as_posix()}")
os.environ["AI_PROVIDER"] = "disabled"
os.environ["REPLAY_ENGINE"] = "off"  # в тестах часы двигаются детерминированно вручную
os.environ["DEMO_PASSWORD"] = "test-password-123"

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import db as dbmod  # noqa: E402
from app import models as m  # noqa: E402
from app.auth import hash_password  # noqa: E402
from app.seed import import_fixtures, seed_demo  # noqa: E402

PASSWORD = os.environ["DEMO_PASSWORD"]


def _migrate():
    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    command.upgrade(cfg, "head")


def _seed_org_b():
    """Вторая компания с собственной копией S01 — для негативных проверок изоляции."""
    s = dbmod.session_factory()()
    org = m.Organization(slug="org-b", title="Компания B")
    s.add(org)
    s.flush()
    area = m.Area(organization_id=org.id, slug="plastics", title="Пластмассы")
    s.add(area)
    s.flush()
    s.add(m.Machine(organization_id=org.id, area_id=area.id, external_id="TPA-01", title="TPA-01"))
    s.add(m.DataSource(organization_id=org.id, slug="training-01", title="Учебный набор B"))
    user = m.User(username="bob", display_name="Мастер B", password_hash=hash_password(PASSWORD))
    s.add(user)
    s.flush()
    ms = m.Membership(user_id=user.id, organization_id=org.id)
    s.add(ms)
    s.flush()
    s.add(m.RoleAssignment(membership_id=ms.id, role="master", scope_type="organization", scope_ids=[]))
    s.commit()
    s.close()
    from sqlalchemy import select

    from app import ingestion

    s = dbmod.session_factory()()
    org = s.scalar(select(m.Organization).where(m.Organization.slug == "org-b"))
    src = s.scalar(select(m.DataSource).where(m.DataSource.organization_id == org.id))
    folder = BACKEND / "fixtures" / "participant" / "basic" / "S01"
    batch = ingestion.create_preview(s, org, src, [(p.name, p.read_bytes()) for p in folder.glob("*.csv")], None)
    ingestion.commit_batch(s, org, src, batch)
    s.close()


@pytest.fixture(scope="session", autouse=True)
def database():
    dbmod.configure(os.environ["DATABASE_URL"])
    _migrate()
    seed_demo(PASSWORD)
    import_fixtures()
    _seed_org_b()
    yield


@pytest.fixture(scope="session")
def app_():
    from app.main import app

    return app


def login(app, username: str) -> TestClient:
    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"username": username, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture
def as_user(app_):
    return lambda username: login(app_, username)
