"""Вторая организация для сквозных тестов изоляции (приёмка R08, ADR-0007).

Запускается из e2e/server.mjs после `python -m app.seed demo` на временной базе e2e (DATABASE_URL).
В seed второй компании нет, а HTTP API организации не создаёт, поэтому она заводится здесь — так же,
как в backend/tests/conftest.py: компания `org-b` со своим участком, станком, источником, мастером `bob`
и копией S01, загруженной обычным импортом preview → commit. Код бэкенда не меняется, только вызывается.
Пароль `bob` — тот же DEMO_PASSWORD из окружения или .env; в выводе его нет.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2] / "backend"
sys.path.insert(0, str(BACKEND))

from sqlalchemy import select  # noqa: E402

from app import ingestion  # noqa: E402
from app import models as m  # noqa: E402
from app.auth import hash_password  # noqa: E402
from app.db import session_factory  # noqa: E402


def main() -> None:
    password = os.environ.get("DEMO_PASSWORD", "")
    if len(password) < 8:
        sys.exit("DEMO_PASSWORD не задан")
    db = session_factory()()
    try:
        if db.scalar(select(m.Organization).where(m.Organization.slug == "org-b")):
            return  # повторный запуск на той же базе ничего не дублирует
        org = m.Organization(slug="org-b", title="Компания B")
        db.add(org)
        db.flush()
        area = m.Area(organization_id=org.id, slug="plastics", title="Пластмассы")
        db.add(area)
        db.flush()
        db.add(m.Machine(organization_id=org.id, area_id=area.id, external_id="TPA-01", title="TPA-01"))
        src = m.DataSource(organization_id=org.id, slug="training-01", title="Учебный набор B", kind="import")
        db.add(src)
        user = m.User(
            username="bob", display_name="Мастер B", email="bob@example.test", password_hash=hash_password(password)
        )
        db.add(user)
        db.flush()
        ms = m.Membership(user_id=user.id, organization_id=org.id, status="active")
        db.add(ms)
        db.flush()
        db.add(m.RoleAssignment(membership_id=ms.id, role="master", scope_type="organization", scope_ids=[]))
        db.commit()

        folder = BACKEND / "fixtures" / "participant" / "basic" / "S01"
        files = [(p.name, p.read_bytes()) for p in sorted(folder.glob("*.csv"))]
        batch = ingestion.create_preview(db, org, src, files, None)
        if not batch.report["can_commit"]:
            sys.exit("Импорт S01 в org-b отклонён")
        ingestion.commit_batch(db, org, src, batch)
        print("org-b готова: мастер bob, копия S01")
    finally:
        db.close()


if __name__ == "__main__":
    main()
