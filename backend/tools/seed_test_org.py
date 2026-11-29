"""Вторая организация для проверки изоляции данных в pytest и Playwright."""

import os

from sqlalchemy import select

from app.accounts.auth import hash_password
from app.core.config import PARTICIPANT_DIR
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.equipment import Area, Machine
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.sources import ingestion


def seed_test_org(password: str) -> None:
    """Подготовить мастера bob и его собственную копию S01 через обычный импорт."""
    with session_factory()() as db:
        if db.scalar(select(Organization).where(Organization.slug == "org-b")):
            return  # повторный запуск на той же базе ничего не дублирует
        org = Organization(slug="org-b", title="Компания B")
        db.add(org)
        db.flush()
        area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
        db.add(area)
        db.flush()
        db.add(Machine(organization_id=org.id, area_id=area.id, external_id="TPA-01", title="TPA-01"))
        src = DataSource(organization_id=org.id, slug="training-01", title="Учебный набор B", kind="import")
        db.add(src)
        user = User(
            username="bob", display_name="Мастер B", email="bob@example.test", password_hash=hash_password(password)
        )
        db.add(user)
        db.flush()
        ms = Membership(user_id=user.id, organization_id=org.id, status="active")
        db.add(ms)
        db.flush()
        db.add(RoleAssignment(membership_id=ms.id, role="master", scope_type="organization", scope_ids=[]))
        db.flush()

        folder = PARTICIPANT_DIR / "basic" / "S01"
        files = [(p.name, p.read_bytes()) for p in sorted(folder.glob("*.csv"))]
        batch = ingestion.create_preview(db, org, src, files, None)
        if not batch.report["can_commit"]:
            raise RuntimeError("Импорт S01 в org-b отклонён")
        ingestion.commit_batch(db, org, src, batch)


if __name__ == "__main__":
    seed_test_org(os.environ["DEMO_PASSWORD"])
