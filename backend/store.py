import hashlib
import hmac
import os
import secrets
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

ROOT = Path(__file__).resolve().parent.parent


def connect():
    return psycopg.connect(os.environ["DATABASE_URL"], row_factory=dict_row)


def password_hash(password, salt):
    return hashlib.scrypt(
        password.encode(), salt=bytes.fromhex(salt), n=2**15, r=8, p=1, maxmem=67108864
    ).hex()


def matches(password, encoded):
    salt, digest = encoded.split(".")
    return hmac.compare_digest(password_hash(password, salt), digest)


def migrate():
    with connect() as conn:
        conn.execute("SELECT pg_advisory_xact_lock(718322)")
        conn.execute((ROOT / "backend/migrations/001.sql").read_text())


def seed():
    migrate()
    password = os.environ.get("RADUGA_MASTER_PASSWORD")
    if not password or len(password) < 12:
        raise SystemExit("Задайте RADUGA_MASTER_PASSWORD (минимум 12 символов)")
    salt = secrets.token_hex(16)
    with connect() as conn:
        conn.execute(
            """INSERT INTO members VALUES ('sergey',%s,'raduga-demo','Сергей Волков','master',ARRAY['TPA-01','TPA-02'])
                     ON CONFLICT(username) DO NOTHING""",
            (salt + "." + password_hash(password, salt),),
        )


if __name__ == "__main__":
    seed()
