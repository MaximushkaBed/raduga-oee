"""Явная seed-команда для демонстрационной организации.

    python -m app.demo.seed demo                  # организация, участок, станки, источник, учётки
    python -m app.demo.seed demo --import-fixtures  # плюс импорт basic/S01 и advanced через обычный импорт
    python -m app.demo.seed floor                 # демо-участок: 6 ноября на пяти станках (app/demo/floor.py)
    python -m app.demo.seed scenario              # пример сценария на 21 день и его прогон (app/demo/scenario.py)

Пароль демо-учёток берётся из переменной окружения DEMO_PASSWORD (в репозитории его нет).
Участнические CSV не импортируются незаметно в каждую новую компанию — только этой командой,
и идут через обычный preview → commit с теми же проверками
(specs/backend/modules/production.md). Повторный запуск ничего не дублирует.

При DEMO_MODE=on та же команда дополнительно создаёт отдельную учебную организацию и три
учётные записи без пароля «мастер / руководитель / администратор» для POST /api/v1/demo/session (app/accounts/demo_accounts.py);
с --import-fixtures данные импортируются и туда. Без DEMO_MODE этих учёток нет.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from app.accounts import demo_accounts
from app.accounts.auth import hash_password
from app.core.config import CONTRACTS_DIR, PARTICIPANT_DIR
from app.db.crud import accounts as accounts_crud
from app.db.crud import demo as demo_crud
from app.db.crud import equipment as equipment_crud
from app.db.crud import sources as sources_crud
from app.db.models.accounts import Membership, Organization
from app.db.models.equipment import Area, Machine
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.demo import floor
from app.demo import scenario as example_scenario
from app.sources import ingestion

FIXTURES = PARTICIPANT_DIR


def _demo_spec() -> dict:
    return json.loads((CONTRACTS_DIR / "demo_accounts.example.json").read_text(encoding="utf-8"))


def _ensure_org_catalog(db, slug: str, title: str, spec: dict) -> Organization:
    """Организация с участком, станками и источниками из demo_accounts.example.json; без commit."""
    org = demo_crud.get_or_create_seed_record(db, Organization, slug=slug, defaults={"title": title})
    area = demo_crud.get_or_create_seed_record(
        db, Area, organization_id=org.id, slug=spec["area"]["id"], defaults={"title": spec["area"]["title"]}
    )
    for mx in spec["area"]["machines"]:
        demo_crud.get_or_create_seed_record(
            db, Machine, organization_id=org.id, external_id=mx, defaults={"area_id": area.id, "title": mx}
        )
    demo_crud.get_or_create_seed_record(
        db,
        DataSource,
        organization_id=org.id,
        slug="training-01",
        defaults={"title": "Данные кейса · S01–S10", "kind": "import"},
    )
    demo_crud.get_or_create_seed_record(
        db,
        DataSource,
        organization_id=org.id,
        slug="stream-01",
        defaults={"title": "Поток со станка (HTTP)", "kind": "stream"},
    )
    return org


def seed_demo(password: str) -> Organization:
    """Создаёт демо-организацию, участок, станки, источники и учётки с ролями из demo_accounts.example.json.

    Существующих пользователей не меняет (пароль не перезаписывается), роли выдаёт только новому членству.
    """
    spec = _demo_spec()
    db = session_factory()()
    try:
        org = _ensure_org_catalog(db, spec["organization"]["id"], spec["organization"]["title"], spec)
        for acc in spec["accounts"]:
            user = accounts_crud.user_by_name(db, acc["username"])
            if user is None:
                user = accounts_crud.create_user(
                    db,
                    username=acc["username"],
                    display_name=acc["display_name"],
                    email=acc["email"],
                    password_hash=hash_password(password),
                )
                db.flush()
            ms = demo_crud.get_or_create_seed_record(
                db, Membership, user_id=user.id, organization_id=org.id, defaults={"status": "active"}
            )
            if not ms.assignments:  # роли — только при первом запуске, ручные правки не затираются
                for a in acc["assignments"]:
                    accounts_crud.create_role_assignment(
                        db, membership_id=ms.id, role=a["role"], scope_type=a["scope_type"], scope_ids=a["scope_ids"]
                    )
        db.commit()
        return org
    finally:
        db.close()


def seed_role_switch() -> Organization:
    """Отдельная учебная организация и учётки «мастер / руководитель / администратор» без пароля для POST /demo/session.

    Только при DEMO_MODE=on (иначе RuntimeError): на обычном старте и без флага этих учёток нет.
    Штатную raduga-demo и её учётки не трогает: у них свои логины, своя организация (demo_accounts.ROLE_SWITCH_ORG)
    и хеш-маркер без пароля. Логин, уже занятый учёткой с паролем или участником другой организации,
    не перехватывается — команда останавливается. Повторный запуск возвращает назначения учёток к эталону.
    """
    if not demo_accounts.demo_mode_enabled():
        raise RuntimeError("DEMO_MODE выключен: учебные роли не создаются.")
    db = session_factory()()
    try:
        org = demo_crud.get_or_create_seed_record(
            db,
            Organization,
            slug=demo_accounts.ROLE_SWITCH_ORG,
            defaults={"id": demo_accounts.ROLE_SWITCH_ORG_ID, "title": demo_accounts.ROLE_SWITCH_ORG_TITLE},
        )
        demo_accounts.check_isolated_org(db, org)
        _ensure_org_catalog(db, org.slug, org.title, _demo_spec())
        for account in demo_accounts.ROLE_SWITCH_ACCOUNTS.values():
            user = accounts_crud.user_by_name(db, account.username)
            if user is None:
                user = accounts_crud.create_user(
                    db,
                    username=account.username,
                    display_name=account.display_name,
                    email=None,
                    password_hash=demo_accounts.NO_PASSWORD_HASH,
                )
                db.flush()
            demo_accounts.enforce_fixed_access(db, org, user, account)
        db.commit()
        return org
    except demo_accounts.RoleSwitchUnavailable as exc:
        db.rollback()
        raise SystemExit(f"Учебные роли не созданы: {exc.message}") from None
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
        org = accounts_crud.org_by_slug(db, org_slug)
        src = sources_crud.find_source(db, org.id, source_slug)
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


def seed_floor(org_slug: str) -> dict:
    """Демо-участок в организации: станки TPA-01…TPA-05 на участке, источник demo-floor и его CSV.

    Отдельный источник, а не дописывание в training-01: учебный набор держит контрольные числа кейса.
    Станки добавляются в участок из demo_accounts.example.json — права по участку на них распространяются
    сразу, назначения по станку (оператор TPA-01) остаются узкими. Импорт — обычный preview → commit;
    повторный запуск находит те же строки дубликатами и ничего не добавляет.
    """
    spec = _demo_spec()
    db = session_factory()()
    try:
        org = accounts_crud.org_by_slug(db, org_slug)
        if org is None:
            raise SystemExit(f"Организации {org_slug} нет: сначала выполните python -m app.demo.seed demo.")
        area = equipment_crud.area_by_slug(db, org.id, spec["area"]["id"])
        for mx in floor.MACHINES:
            demo_crud.get_or_create_seed_record(
                db, Machine, organization_id=org.id, external_id=mx, defaults={"area_id": area.id, "title": mx}
            )
        src = demo_crud.get_or_create_seed_record(
            db,
            DataSource,
            organization_id=org.id,
            slug=floor.SOURCE_SLUG,
            defaults={"title": floor.SOURCE_TITLE, "kind": floor.SOURCE_KIND},
        )
        src.kind = floor.SOURCE_KIND  # стенд, засеянный до появления вида showcase
        db.commit()
        batch = ingestion.create_preview(db, org, src, floor.floor_files(), None)
        if not batch.report["can_commit"]:
            raise SystemExit(f"Импорт демо-участка отклонён: {batch.report['errors'][:5]}")
        report = ingestion.commit_batch(db, org, src, batch)
        return {"org": org.slug, "new_records": report["new_records"]}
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
    sub.add_parser("floor", help="демо-участок: 6 ноября на пяти станках в отдельном источнике")
    sub.add_parser("scenario", help="пример сценария на 21 день с прогоном: прогнозы появятся сами")
    args = p.parse_args(argv)
    if args.cmd == "scenario":
        orgs = [_demo_spec()["organization"]["id"]]
        if demo_accounts.demo_mode_enabled():
            orgs.append(demo_accounts.ROLE_SWITCH_ORG)
        for slug in orgs:
            with session_factory()() as db:
                r = example_scenario.seed_scenario(db, slug)
            if "skipped" in r:
                print(f"Пример сценария в {r['org']} не создан: {r['skipped']}")
            else:
                state = "запущен" if r["created"] else "уже есть"
                print(f"Пример сценария в {r['org']} {state}, прогон {r['run_id']}")
        return
    if args.cmd == "floor":
        orgs = [_demo_spec()["organization"]["id"]]
        if demo_accounts.demo_mode_enabled():
            orgs.append(demo_accounts.ROLE_SWITCH_ORG)
        for slug in orgs:
            r = seed_floor(slug)
            print(f"Демо-участок в {r['org']}: новых записей {r['new_records']}")
        return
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
        if demo_accounts.demo_mode_enabled():
            roles_org = seed_role_switch()
            print(f"DEMO_MODE=on: учебные роли без пароля в {roles_org.slug} (POST /api/v1/demo/session).")
            if args.import_fixtures:
                for r in import_fixtures(roles_org.slug):
                    print(f"Импорт {r['folder']} в {roles_org.slug}: новых записей {r['new_records']}")


if __name__ == "__main__":
    main()
