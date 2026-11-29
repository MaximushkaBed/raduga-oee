"""Проверка транзакций разбора остановки на PostgreSQL. Прикладной сервис не запускается."""

import os
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import psycopg
from psycopg import sql

DDL = """
CREATE TABLE stop (id int PRIMARY KEY, evidence_rev int NOT NULL, decision_rev int NOT NULL);
INSERT INTO stop VALUES (1, 7, 0);
CREATE TABLE operation (
    id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    stop_id int REFERENCES stop, actor int NOT NULL, evidence_rev int NOT NULL,
    state text NOT NULL DEFAULT 'queued', delivery int NOT NULL DEFAULT 1,
    attempt int NOT NULL DEFAULT 0, lease_until timestamptz
);
CREATE UNIQUE INDEX active_input ON operation (stop_id, actor, evidence_rev)
    WHERE state IN ('queued', 'running');
CREATE TABLE receipt (actor int, stop_id int, key text, op int REFERENCES operation,
    PRIMARY KEY (actor, stop_id, key));
CREATE TABLE outbox (op int REFERENCES operation, delivery int, PRIMARY KEY (op, delivery));
CREATE TABLE result (op int PRIMARY KEY REFERENCES operation, category text NOT NULL);
"""


def first(conn, query, args=()):
    row = conn.execute(query, args).fetchone()
    return row[0] if row else None


def request(conn, key):
    # При READ COMMITTED поиск квитанции выполняется отдельным запросом после захвата строки.
    with conn.transaction():
        revision = first(conn, "SELECT evidence_rev FROM stop WHERE id=1 FOR UPDATE")
        op = first(conn, "SELECT op FROM receipt WHERE actor=11 AND stop_id=1 AND key=%s", (key,))
        if op is not None:
            return op
        op = first(
            conn,
            """SELECT id FROM operation WHERE stop_id=1 AND actor=11 AND evidence_rev=%s
                            AND state IN ('queued','running')""",
            (revision,),
        )
        if op is None:
            op = first(
                conn, "INSERT INTO operation(stop_id,actor,evidence_rev) VALUES (1,11,%s) RETURNING id", (revision,)
            )
            conn.execute("INSERT INTO outbox VALUES (%s,1)", (op,))
        conn.execute("INSERT INTO receipt VALUES (11,1,%s,%s)", (key, op))
        return op


def claim(conn, op, delivery):
    return first(
        conn,
        """UPDATE operation SET state='running', attempt=attempt+1,
                          lease_until=clock_timestamp()+interval '5 minutes'
                          WHERE id=%s AND delivery=%s AND state='queued' RETURNING attempt""",
        (op, delivery),
    )


def finish(conn, op, attempt, category):
    with conn.transaction():
        won = first(
            conn,
            """UPDATE operation SET state='succeeded', lease_until=NULL
                             WHERE id=%s AND state='running' AND attempt=%s
                             AND lease_until>clock_timestamp() RETURNING id""",
            (op, attempt),
        )
        if won is not None:
            conn.execute("INSERT INTO result VALUES (%s,%s)", (op, category))
        return won


def exercise(dsn, schema):
    def connect():
        return psycopg.connect(dsn, autocommit=True, options=f"-csearch_path={schema} -cstatement_timeout=8000")

    barrier = Barrier(2, timeout=8)

    def together(fn, args):
        def run(arg):
            with connect() as conn:
                barrier.wait()
                return fn(conn, arg)

        with ThreadPoolExecutor(max_workers=2) as pool:
            return list(pool.map(run, args))

    with connect() as conn:
        conn.execute(DDL)
        a, b = together(request, ("click-a", "click-b"))
        assert a == b and first(conn, "SELECT count(*) FROM outbox") == 1
        assert first(conn, "SELECT count(*) FROM receipt") == 2
        winners = together(lambda session, op: claim(session, op, 1), (a, a))
        assert winners.count(1) == winners.count(None) == 1

        # Имитируем истекший срок без ожидания реальных пяти минут.
        conn.execute("UPDATE operation SET lease_until=clock_timestamp()-interval '1 second' WHERE id=%s", (a,))
        assert finish(conn, a, 1, "failure") is None
        with conn.transaction():
            delivery = first(
                conn,
                """UPDATE operation SET delivery=delivery+1,state='queued',lease_until=NULL
                                      WHERE id=%s AND state='running' AND lease_until<=clock_timestamp()
                                      RETURNING delivery""",
                (a,),
            )
            assert delivery == 2
            conn.execute("INSERT INTO outbox VALUES (%s,%s)", (a, delivery))
        assert claim(conn, a, 1) is None
        assert claim(conn, a, 2) == 2

        # Пока новый исполнитель считает версию 7, мастер правит заметку и подтверждает решение.
        conn.execute("UPDATE stop SET evidence_rev=8,decision_rev=1 WHERE id=1")
        newer = request(conn, "click-c")
        assert newer != a and request(conn, "click-a") == a
        assert claim(conn, newer, 1) == 1
        assert finish(conn, newer, 1, "other") == newer
        assert finish(conn, a, 2, "failure") == a
        assert finish(conn, a, 1, "changeover") is None
        current = first(
            conn,
            """SELECT result.op FROM result JOIN operation ON operation.id=result.op
                                 JOIN stop ON stop.id=operation.stop_id
                                 WHERE operation.evidence_rev=stop.evidence_rev""",
        )
        assert current == newer
        assert first(conn, "SELECT count(*) FROM result") == 2
        assert first(conn, "SELECT decision_rev FROM stop") == 1


if __name__ == "__main__":
    dsn = os.environ["RADUGA_AUDIT_DATABASE_URL"]
    schema = "assessment_lab_" + uuid4().hex
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        try:
            exercise(dsn, schema)
            print("Два запроса, один захват, смена аренды, старый ответ и решение мастера: OK")
        finally:
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
