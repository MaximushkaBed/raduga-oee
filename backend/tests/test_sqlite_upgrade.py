"""Проверка атомарного переноса ранее заполненной локальной БД при пересоздании таблиц."""

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

from app.core.config import BACKEND_DIR
from app.db import session as db


def test_populated_sqlite_upgrade_is_atomic(tmp_path, monkeypatch):
    """Отказ по составному FK сохраняет прежнюю схему, исправленный станок переживает откат."""
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    monkeypatch.setattr(db, "engine", lambda: engine)
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    base, target = "603fc663d4e7", "da71c08b4f21"
    command.upgrade(cfg, base)
    with engine.begin() as conn:
        conn.exec_driver_sql("INSERT INTO organizations(id,slug,title) VALUES ('a','a','А'), ('b','b','Б')")
        conn.exec_driver_sql("INSERT INTO areas(id,organization_id,slug,title) VALUES ('area','a','area','Участок')")
        conn.exec_driver_sql("""
            INSERT INTO machines(id,organization_id,area_id,external_id,title) VALUES ('m','b','area','TPA','Станок')
        """)
        schema = conn.exec_driver_sql("SELECT name,sql FROM sqlite_master ORDER BY name").all()
    with pytest.raises(RuntimeError, match="внешние ключи"):
        command.upgrade(cfg, target)
    with engine.begin() as conn:
        assert conn.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one() == base
        assert conn.exec_driver_sql("SELECT name,sql FROM sqlite_master ORDER BY name").all() == schema
        assert conn.exec_driver_sql("PRAGMA foreign_keys").scalar_one() == 1
        assert conn.exec_driver_sql("SELECT organization_id FROM machines WHERE id='m'").scalar_one() == "b"
        conn.exec_driver_sql("UPDATE machines SET organization_id='a' WHERE id='m'")
    for migrate, revision in ((command.upgrade, target), (command.downgrade, base), (command.upgrade, target)):
        migrate(cfg, revision)
        with engine.connect() as conn:
            assert conn.exec_driver_sql("SELECT version_num FROM alembic_version").scalar_one() == revision
            assert conn.exec_driver_sql("SELECT organization_id,area_id FROM machines WHERE id='m'").one() == (
                "a",
                "area",
            )
            assert not conn.exec_driver_sql("PRAGMA foreign_key_check").all()
    engine.dispose()
