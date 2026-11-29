"""Миграции на заполненной PostgreSQL: перенос данных и атомарный отказ без частичных изменений.

Каждый тест получает пустую соседнюю схему тестовой БД (фикстура migration_engine) и ходит по ревизиям
только в ней. PostgreSQL выполняет DDL внутри транзакции миграции, поэтому при отказе версия Alembic,
каталог (колонки, ограничения, индексы) и строки обязаны остаться ровно такими, как до попытки.
"""

import codecs
import hashlib
import uuid
from datetime import UTC, datetime

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import MetaData, Table, select, text
from sqlalchemy.exc import IntegrityError

from app.core.config import BACKEND_DIR

# Снимок каталога текущей схемы. Сравнение снимков ловит частично применённый DDL.
CATALOG = text("""
    SELECT 'column', table_name || '.' || column_name, data_type || ' ' || is_nullable
      FROM information_schema.columns
     WHERE table_schema = current_schema()
    UNION ALL
    SELECT 'constraint', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid)
      FROM pg_constraint
     WHERE connamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
    UNION ALL
    SELECT 'index', tablename || '.' || indexname, indexdef
      FROM pg_indexes
     WHERE schemaname = current_schema()
     ORDER BY 1, 2
""")


def _alembic() -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    return cfg


def _revision(conn) -> str:
    return conn.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one()


def _catalog(engine) -> list:
    with engine.connect() as conn:
        return conn.execute(CATALOG).all()


def _new_id() -> str:
    return str(uuid.uuid4())


def test_archive_roundtrip_and_atomic_refusal(migration_engine):
    """Текст прежних файлов переходит в байты по хешу; откат, теряющий байты, отменяется целиком."""
    engine, cfg = migration_engine, _alembic()
    previous, archive = "da71c08b4f21", "8d41ad0b62ce"
    command.upgrade(cfg, previous)
    metadata = MetaData()
    metadata.reflect(engine)
    tables = metadata.tables
    files = tables["source_files"]
    org_id, source_id, batch_id = _new_id(), _new_id(), _new_id()
    ids = {"a": _new_id(), "b": _new_id()}
    original = {"a": b"name\r\nvalue\r\n", "b": codecs.BOM_UTF8 + "имя\n".encode()}
    with engine.begin() as conn:
        conn.execute(tables["organizations"].insert().values(id=org_id, slug=org_id, title="Цех"))
        conn.execute(
            tables["data_sources"]
            .insert()
            .values(id=source_id, organization_id=org_id, slug=source_id, title="ТПА", kind="import")
        )
        conn.execute(
            tables["import_batches"]
            .insert()
            .values(
                id=batch_id,
                organization_id=org_id,
                source_id=source_id,
                checksum="x",
                status="preview",
                created_at=datetime.now(UTC),
                report={},
            )
        )
        for key, data in original.items():
            conn.execute(
                files.insert().values(
                    id=ids[key],
                    batch_id=batch_id,
                    filename=key + ".csv",
                    schema="cycles",
                    sha256=hashlib.sha256(data).hexdigest(),
                    content=data.decode("utf-8-sig"),
                )
            )
        # Хеш «b» не подтверждает ни текст, ни текст с BOM: оригинал неизвестен, остаётся legacy_text.
        conn.execute(files.update().where(files.c.id == ids["b"]).values(sha256="0" * 64))

    def check(expected_revision, values):
        key_of = {file_id: key for key, file_id in ids.items()}
        with engine.connect() as conn:
            assert _revision(conn) == expected_revision
            table = Table("source_files", MetaData(), autoload_with=conn)
            ours = table.c.batch_id == batch_id
            if expected_revision == previous:
                rows = conn.execute(select(table.c.id, table.c.content).where(ours))
                assert {key_of[file_id]: content for file_id, content in rows} == values
            else:
                rows = conn.execute(
                    select(table.c.id, table.c.content_bytes, table.c.legacy_text, table.c.sha256).where(ours)
                )
                assert {key_of[file_id]: (data, txt, digest) for file_id, data, txt, digest in rows} == values

    text_values = {key: data.decode("utf-8-sig") for key, data in original.items()}
    values = {
        "a": (original["a"], None, hashlib.sha256(original["a"]).hexdigest()),
        "b": (None, text_values["b"], "0" * 64),
    }
    command.upgrade(cfg, archive)
    check(archive, values)
    command.downgrade(cfg, previous)
    check(previous, text_values)
    with engine.begin() as conn:
        conn.execute(
            files.update().where(files.c.id == ids["b"]).values(sha256=hashlib.sha256(original["b"]).hexdigest())
        )
    command.upgrade(cfg, archive)
    values["b"] = (original["b"], None, hashlib.sha256(original["b"]).hexdigest())
    check(archive, values)

    # Новая версия архивирует и ошибочные загрузки. Старая схема не может прочесть такой файл.
    with engine.begin() as conn:
        table = Table("source_files", MetaData(), autoload_with=conn)
        digest = hashlib.sha256(b"\xff").hexdigest()
        conn.execute(table.update().where(table.c.id == ids["b"]).values(content_bytes=b"\xff", sha256=digest))
    before = _catalog(engine)
    with pytest.raises(RuntimeError, match="только UTF-8"):
        command.downgrade(cfg, previous)
    # До отказа на «b» откат уже снял CHECK и мог перенести текст «a»: транзакция отменяет и это.
    assert _catalog(engine) == before
    check(archive, values | {"b": (b"\xff", None, digest)})


def test_scope_key_refusal_keeps_schema_and_rows(migration_engine):
    """Отказ по составному FK сохраняет прежнюю схему; исправленный станок переживает откат и повтор."""
    engine, cfg = migration_engine, _alembic()
    base, target = "603fc663d4e7", "da71c08b4f21"
    command.upgrade(cfg, base)
    org_a, org_b, area_id, machine_id = _new_id(), _new_id(), _new_id(), _new_id()
    machine = text("SELECT organization_id, area_id FROM machines WHERE id = :id")
    scope_key = text("""
        SELECT EXISTS (
            SELECT FROM pg_constraint
             WHERE conname = 'fk_machines_areas_scope'
               AND connamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
        )
    """)
    with engine.begin() as conn:
        conn.execute(
            text("INSERT INTO organizations (id, slug, title) VALUES (:a, :a, 'А'), (:b, :b, 'Б')"),
            {"a": org_a, "b": org_b},
        )
        conn.execute(
            text("INSERT INTO areas (id, organization_id, slug, title) VALUES (:id, :org, 'area', 'Участок')"),
            {"id": area_id, "org": org_a},
        )
        # Станок организации Б на участке организации А: прежняя схема такое допускала.
        conn.execute(
            text("""
                INSERT INTO machines (id, organization_id, area_id, external_id, title)
                VALUES (:id, :org, :area, 'TPA', 'Станок')
            """),
            {"id": machine_id, "org": org_b, "area": area_id},
        )
    schema = _catalog(engine)

    with pytest.raises(IntegrityError, match="fk_machines_areas_scope"):
        command.upgrade(cfg, target)
    assert _catalog(engine) == schema  # ни одного уже созданного ключа или CHECK не осталось
    with engine.begin() as conn:
        assert _revision(conn) == base
        assert conn.execute(machine, {"id": machine_id}).one() == (org_b, area_id)
        conn.execute(
            text("UPDATE machines SET organization_id = :org WHERE id = :id"), {"org": org_a, "id": machine_id}
        )

    for migrate, revision in ((command.upgrade, target), (command.downgrade, base), (command.upgrade, target)):
        migrate(cfg, revision)
        with engine.connect() as conn:
            assert _revision(conn) == revision
            assert conn.execute(machine, {"id": machine_id}).one() == (org_a, area_id)
            assert conn.scalar(scope_key) == (revision == target)
        if revision == base:
            assert _catalog(engine) == schema  # откат возвращает каталог базовой ревизии без остатков
