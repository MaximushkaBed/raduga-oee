"""Выгрузить читаемый словарь фактической схемы из системного каталога PostgreSQL."""

import os

import psycopg


def render(conn):
    """Вывести поля, ограничения и индексы в едином снимке схемы."""
    conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
    conn.execute("SET LOCAL search_path = public, pg_catalog")
    head = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    tables = conn.execute("""SELECT oid, relname FROM pg_class WHERE relnamespace='public'::regnamespace
                             AND relkind='r' ORDER BY relname""").fetchall()
    print(f"# Физическая схема БД `{head}`\n")
    print(
        "Справочник получен из PostgreSQL. Каждая таблица содержит поля, ограничения и самостоятельные индексы. "
        "Первичные и уникальные ограничения имеют собственные индексы. [Миграция и восстановление](database-migrations.md)\n"
    )
    print(" · ".join(f"[{table}](#{table})" for _, table in tables))
    for oid, name in tables:
        print(f"\n## {name}\n")
        print("| Поле | Тип PostgreSQL | NULL | По умолчанию в БД |\n|---|---|---|---|")
        columns = conn.execute(
            """SELECT a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull,
                                  pg_get_expr(d.adbin,d.adrelid) FROM pg_attribute a LEFT JOIN pg_attrdef d
                                  ON d.adrelid=a.attrelid AND d.adnum=a.attnum
                                  WHERE a.attrelid=%s AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum""",
            (oid,),
        )
        for col, typ, required, default in columns:
            print(f"| `{col}` | `{typ}` | {'нет' if required else 'да'} | {default or '—'} |")
        constraints = conn.execute(
            """SELECT conname,pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid=%s
                                      AND contype IN ('p','u','f','c','x') ORDER BY contype,conname""",
            (oid,),
        )
        print()
        for constraint, definition in constraints:
            print(f"- `{constraint}` — `{definition}`")
        indexes = conn.execute(
            """SELECT pg_get_indexdef(i.indexrelid) FROM pg_index i WHERE i.indrelid=%s
                                  AND NOT EXISTS (SELECT FROM pg_constraint c WHERE c.conindid=i.indexrelid
                                  AND c.contype IN ('p','u','x')) ORDER BY i.indexrelid::regclass::text""",
            (oid,),
        )
        for (definition,) in indexes:
            print(f"- `{definition}`")


if __name__ == "__main__":
    with psycopg.connect(os.environ["RADUGA_PREFLIGHT_DSN"]) as conn:
        render(conn)
