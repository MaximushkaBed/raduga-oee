"""Переход текстового архива в байтовый формат и безопасный отказ при потере данных."""

import codecs
import hashlib
from datetime import UTC, datetime

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import MetaData, Table, create_engine, select

from app.core.config import BACKEND_DIR
from app.db import session as db


def test_archive_roundtrip_and_atomic_refusal(tmp_path, monkeypatch):
    previous, archive = "da71c08b4f21", "8d41ad0b62ce"
    engine = create_engine(f"sqlite:///{tmp_path / 'archive.db'}")
    monkeypatch.setattr(db, "engine", lambda: engine)
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    command.upgrade(cfg, previous)
    metadata = MetaData()
    metadata.reflect(engine)
    tables = metadata.tables
    files = tables["source_files"]
    original = {"a": b"name\r\nvalue\r\n", "b": codecs.BOM_UTF8 + "имя\n".encode()}
    with engine.begin() as conn:
        conn.execute(tables["organizations"].insert().values(id="org", slug="org", title="Цех"))
        conn.execute(
            tables["data_sources"]
            .insert()
            .values(id="src", organization_id="org", slug="src", title="ТПА", kind="import")
        )
        conn.execute(
            tables["import_batches"]
            .insert()
            .values(
                id="batch",
                organization_id="org",
                source_id="src",
                checksum="x",
                status="preview",
                created_at=datetime.now(UTC),
                report={},
            )
        )
        for key, data in original.items():
            conn.execute(
                files.insert().values(
                    id=key,
                    batch_id="batch",
                    filename=key + ".csv",
                    schema="cycles",
                    sha256=hashlib.sha256(data).hexdigest(),
                    content=data.decode("utf-8-sig"),
                )
            )
        conn.execute(files.update().where(files.c.id == "b").values(sha256="0" * 64))

    def check(expected_revision, values):
        with engine.connect() as conn:
            assert conn.scalar(select(tables["alembic_version"].c.version_num)) == expected_revision
            table = Table("source_files", MetaData(), autoload_with=conn)
            if expected_revision == previous:
                assert dict(conn.execute(select(table.c.id, table.c.content)).all()) == values
            else:
                rows = conn.execute(select(table.c.id, table.c.content_bytes, table.c.legacy_text, table.c.sha256))
                assert {key: (data, text, digest) for key, data, text, digest in rows} == values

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
        conn.execute(files.update().where(files.c.id == "b").values(sha256=hashlib.sha256(original["b"]).hexdigest()))
    command.upgrade(cfg, archive)
    values["b"] = (original["b"], None, hashlib.sha256(original["b"]).hexdigest())
    check(archive, values)
    # Новая версия архивирует и ошибочные загрузки. Старая схема не может прочесть такой файл.
    with engine.begin() as conn:
        table = Table("source_files", MetaData(), autoload_with=conn)
        digest = hashlib.sha256(b"\xff").hexdigest()
        conn.execute(table.update().where(table.c.id == "b").values(content_bytes=b"\xff", sha256=digest))
    with pytest.raises(RuntimeError, match="только UTF-8"):
        command.downgrade(cfg, previous)
    check(archive, values | {"b": (b"\xff", None, digest)})
    engine.dispose()
