"""Прочитать только счётчики нарушений будущих ограничений, не выводя исходные строки."""

import importlib.util
import os
from pathlib import Path

import psycopg
from psycopg import sql

REVISION = Path(__file__).resolve().parents[1] / "migrations" / "versions" / "da71c08b4f21_integrity.py"
spec = importlib.util.spec_from_file_location("raduga_integrity", REVISION)
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


def counts(conn):
    """Подсчитать по каждому новому ограничению строки, которые остановят обновление."""
    results = {}
    relations = [(child, parent, cols, (*cols[:-1], "id")) for child, parent, cols in migration.RELATIONS]
    relations.append(("stop_events", "state_observations", ("shift_id", "state_record_id"), ("shift_id", "record_id")))
    for child, parent, cols, targets in relations:
        match = sql.SQL(" AND ").join(
            sql.SQL("p.{} = c.{}").format(sql.Identifier(target), sql.Identifier(col))
            for col, target in zip(cols, targets, strict=True)
        )
        query = sql.SQL("""SELECT count(*) FROM {} c WHERE c.{} IS NOT NULL
                           AND NOT EXISTS (SELECT FROM {} p WHERE {})""")
        results[f"{child} -> {parent}"] = conn.execute(
            query.format(sql.Identifier(child), sql.Identifier(cols[-1]), sql.Identifier(parent), match)
        ).fetchone()[0]
    for table, suffix, condition in migration.CHECKS:
        query = sql.SQL("SELECT count(*) FROM {} WHERE ({}) IS FALSE")
        # condition взято исключительно из зафиксированной миграции.
        results[f"{table}.{suffix}"] = conn.execute(query.format(sql.Identifier(table), sql.SQL(condition))).fetchone()[
            0
        ]
    return results


if __name__ == "__main__":
    with psycopg.connect(os.environ["RADUGA_PREFLIGHT_DSN"]) as conn:
        conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        conn.execute("SET LOCAL search_path = public, pg_catalog")
        mismatches = {key: count for key, count in counts(conn).items() if count}
    print(mismatches or "Нарушений проверяемых FK и CHECK нет.")
    raise SystemExit(bool(mismatches))
