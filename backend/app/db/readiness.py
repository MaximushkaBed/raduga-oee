"""Проверка доступности PostgreSQL и совместимости схемы с установленной сборкой."""

from functools import cache
from typing import Literal

import psycopg
from alembic.script import ScriptDirectory

from app.core.config import BACKEND_DIR
from app.db import session


@cache
def _release_heads() -> frozenset[str]:
    return frozenset(ScriptDirectory(str(BACKEND_DIR / "migrations")).get_heads())


def database_readiness() -> Literal["database_unavailable", "schema_mismatch"] | None:
    """Сверяет все ревизии Alembic. Короткое соединение сохраняет search_path приложения."""
    url = session.engine().url
    options = f"{url.query.get('options', '')} -c statement_timeout=1000".strip()
    dsn = url.set(drivername="postgresql").render_as_string(hide_password=False)
    try:
        with psycopg.connect(dsn, connect_timeout=2, options=options, autocommit=True) as conn:
            rows = conn.execute("SELECT version_num FROM alembic_version").fetchall()
    except (psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn):
        return "schema_mismatch"
    except psycopg.Error:
        return "database_unavailable"
    if not rows or {row[0] for row in rows} != _release_heads():
        return "schema_mismatch"
    return None
