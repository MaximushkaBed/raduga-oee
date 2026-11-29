"""Сверка логической копии с неподвижной учебной базой после pg_restore."""

import os

import psycopg
from psycopg import sql


def fingerprint(conn):
    """Сверяем содержимое каждой прикладной таблицы, включая JSON и ссылки."""
    tables = conn.execute("""SELECT tablename FROM pg_tables WHERE schemaname='public'
                             AND tablename <> 'alembic_version' ORDER BY tablename""").fetchall()
    query = sql.SQL("""SELECT count(*),md5(coalesce(string_agg(row_to_json(r)::text, E'\n'
                       ORDER BY row_to_json(r)::text COLLATE "C"),'')) FROM {} r""")
    return {name: conn.execute(query.format(sql.Identifier(name))).fetchone() for (name,) in tables}


def main():
    """Проверить версию схемы и содержимое всех таблиц, вывести только имена расхождений."""
    with (
        psycopg.connect(os.environ["RADUGA_SOURCE_DSN"]) as source,
        psycopg.connect(os.environ["RADUGA_RESTORE_DSN"]) as restored,
    ):
        version = "SELECT version_num FROM alembic_version ORDER BY version_num"
        if source.execute(version).fetchall() != restored.execute(version).fetchall():
            raise SystemExit("Восстановлена другая ревизия Alembic")
        before, after = fingerprint(source), fingerprint(restored)
        different = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
        if different:
            raise SystemExit("Различается содержимое таблиц: " + ", ".join(different))
        print(f"Совпали ревизия Alembic и содержимое {len(before)} таблиц.")


if __name__ == "__main__":
    main()
