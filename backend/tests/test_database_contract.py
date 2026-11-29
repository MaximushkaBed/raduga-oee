"""Сверка ограничений, которые Alembic autogenerate не сравнивает полностью."""

import pytest
from sqlalchemy import CheckConstraint, inspect, text

from app.db import session as db
from app.db.metadata import model_metadata
from app.db.models.investigations import StopEvent


def test_stop_state_scope_is_deferred():
    """Пачка импорта может записать остановку до наблюдения, но не может потерять связь."""
    keys = inspect(db.engine()).get_foreign_keys(StopEvent.__tablename__)
    key = next(item for item in keys if item["name"] == "fk_stop_events_state_record")
    assert key["constrained_columns"] == ["shift_id", "state_record_id"]
    assert key["referred_table"] == "state_observations"
    assert key["referred_columns"] == ["shift_id", "record_id"]
    assert key["options"]["deferrable"] and key["options"]["initially"] == "DEFERRED"


def test_check_definitions_match_postgres_catalog():
    """Сравнить разобранные PostgreSQL выражения CHECK из миграций и SQLAlchemy."""
    engine = db.engine()
    if engine.dialect.name != "postgresql":
        pytest.skip("Сверка разобранных выражений выполняется PostgreSQL")
    read_checks = text("""
        SELECT conname, pg_get_expr(conbin, conrelid)
          FROM pg_constraint
         WHERE conrelid=to_regclass(:table_name) AND contype='c'
    """)
    with engine.begin() as conn:
        for table in model_metadata().sorted_tables:
            actual = dict(conn.execute(read_checks, {"table_name": table.name}).all())
            checks = [item for item in table.constraints if isinstance(item, CheckConstraint)]
            assert actual.keys() == {item.name for item in checks}
            if not checks:
                continue
            # Сервер приводит разные записи литералов и пробелы к одному виду.
            # Временная таблица копирует типы реальных колонок и живёт до конца транзакции.
            scratch = f"contract_{table.name}"
            conn.exec_driver_sql(f'CREATE TEMP TABLE "{scratch}" (LIKE "{table.name}") ON COMMIT DROP')
            for check in checks:
                definition = engine.dialect.ddl_compiler(engine.dialect, None).process(check)
                conn.exec_driver_sql(f'ALTER TABLE "{scratch}" ADD {definition}')
            assert actual == dict(conn.execute(read_checks, {"table_name": f"pg_temp.{scratch}"}).all())
