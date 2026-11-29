"""Явная seed-команда для демонстрационной организации.

    python -m app.demo.seed demo                  # организация, участок, станки, источник, учётки
    python -m app.demo.seed demo --import-fixtures  # плюс импорт basic/S01 и advanced через обычный импорт

Пароль демо-учёток берётся из переменной окружения DEMO_PASSWORD (в репозитории его нет).
Участнические CSV не импортируются незаметно в каждую новую компанию — только этой командой,
и идут через обычный preview → commit с теми же проверками
(specs/backend/modules/production.md). Повторный запуск ничего не дублирует.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from sqlalchemy import select

from app.accounts.auth import hash_password
from app.core.config import CONTRACTS_DIR, PARTICIPANT_DIR
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.equipment import Area, Machine
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.sources import ingestion

FIXTURES = PARTICIPANT_DIR


def _get_or_create(db, model, defaults=None, **where):
    """Находит объект по where или создаёт его с defaults; на этом держится повторяемость seed."""
    obj = db.scalar(select(model).filter_by(**where))
    if obj is None:
        obj = model(**where, **(defaults or {}))
        db.add(obj)
        db.flush()
    return obj


def seed_demo(password: str) -> Organization:
    """Создаёт демо-организацию, участок, станки, источники и учётки с ролями из demo_accounts.example.json.

    Существующих пользователей не меняет (пароль не перезаписывается), роли выдаёт только новому членству.
    """
    spec = json.loads((CONTRACTS_DIR / "demo_accounts.example.json").read_text(encoding="utf-8"))
    db = session_factory()()
    try:
        org = _get_or_create(
            db, Organization, slug=spec["organization"]["id"], defaults={"title": spec["organization"]["title"]}
        )
        area = _get_or_create(
            db, Area, organization_id=org.id, slug=spec["area"]["id"], defaults={"title": spec["area"]["title"]}
        )
        for mx in spec["area"]["machines"]:
            _get_or_create(
                db, Machine, organization_id=org.id, external_id=mx, defaults={"area_id": area.id, "title": mx}
            )
        _get_or_create(
            db,
            DataSource,
            organization_id=org.id,
            slug="training-01",
            defaults={"title": "Учебный набор", "kind": "import"},
        )
        _get_or_create(
            db,
            DataSource,
            organization_id=org.id,
            slug="stream-01",
            defaults={"title": "Поток со станка (HTTP)", "kind": "stream"},
        )
        for acc in spec["accounts"]:
            user = db.scalar(select(User).where(User.username == acc["username"]))
            if user is None:
                user = User(
                    username=acc["username"],
                    display_name=acc["display_name"],
                    email=acc["email"],
                    password_hash=hash_password(password),
                )
                db.add(user)
                db.flush()
            ms = _get_or_create(db, Membership, user_id=user.id, organization_id=org.id, defaults={"status": "active"})
            if not ms.assignments:  # роли — только при первом запуске, ручные правки не затираются
                for a in acc["assignments"]:
                    db.add(
                        RoleAssignment(
                            membership_id=ms.id, role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]
                        )
                    )
        db.commit()
        return org
    finally:
        db.close()


def import_fixtures(org_slug: str = "raduga-demo", source_slug: str = "training-01") -> list[dict]:
    """Импортирует basic/S01 и advanced в один источник обычным preview → commit.

    При повторном запуске уже принятые строки распознаются как дубликаты и не удваивают данные.
    Возвращает число новых записей по каждой папке; отклонённый пакет останавливает команду.
    """
    db = session_factory()()
    results = []
    try:
        org = db.scalar(select(Organization).where(Organization.slug == org_slug))
        src = db.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == source_slug))
        for folder in (FIXTURES / "basic" / "S01", FIXTURES / "advanced"):
            files = [(p.name, p.read_bytes()) for p in sorted(folder.glob("*.csv"))]
            batch = ingestion.create_preview(db, org, src, files, None)
            if not batch.report["can_commit"]:
                raise SystemExit(f"Импорт {folder} отклонён: {batch.report['errors'][:5]}")
            report = ingestion.commit_batch(db, org, src, batch)
            results.append({"folder": str(folder.relative_to(PARTICIPANT_DIR)), "new_records": report["new_records"]})
        return results
    finally:
        db.close()


def main(argv: list[str] | None = None) -> None:
    """Точка входа CLI; DEMO_PASSWORD короче 8 символов не принимается."""
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")  # консоль Windows по умолчанию не в UTF-8 — кириллица ломается
    p = argparse.ArgumentParser(prog="python -m app.demo.seed")
    sub = p.add_subparsers(dest="cmd", required=True)
    d = sub.add_parser("demo", help="создать демонстрационную организацию и учётки")
    d.add_argument("--import-fixtures", action="store_true")
    args = p.parse_args(argv)
    if args.cmd == "demo":
        password = os.environ.get("DEMO_PASSWORD", "")
        if len(password) < 8:
            sys.exit("Задайте DEMO_PASSWORD (не короче 8 символов) в .env или окружении.")
        org = seed_demo(password)
        print(
            f"Организация {org.slug} готова. Логины: см. spec/contracts/demo_accounts.example.json, пароль — DEMO_PASSWORD."
        )
        if args.import_fixtures:
            for r in import_fixtures(org.slug):
                print(f"Импорт {r['folder']}: новых записей {r['new_records']}")


if __name__ == "__main__":
    main()
