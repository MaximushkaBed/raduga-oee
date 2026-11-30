"""Готовность проверяется на реальной схеме PostgreSQL через общедоступный HTTP-вход."""

import socket

from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from app.core.config import BACKEND_DIR
from app.db import session


def assert_unready(client, code):
    response = client.get("/api/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["error"]["code"] == code
    assert body["error"]["details"] == {}
    assert "postgresql://" not in response.text
    assert body["request_id"] == response.headers["X-Request-ID"]


def test_ready_tracks_migrations_and_recovers(app_, migration_engine):
    with TestClient(app_) as client:
        assert_unready(client, "schema_mismatch")
        config = Config(str(BACKEND_DIR / "alembic.ini"))
        config.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
        command.upgrade(config, "head")
        assert client.get("/api/ready").json() == {"ok": True}
        with migration_engine.begin() as conn:
            conn.exec_driver_sql("LOCK TABLE alembic_version IN ACCESS EXCLUSIVE MODE")
            assert_unready(client, "database_unavailable")
            assert client.get("/api/health").json() == {"ok": True}
        assert client.get("/api/ready").status_code == 200
        with migration_engine.begin() as conn:
            conn.exec_driver_sql("UPDATE alembic_version SET version_num = 'stale'")
        assert_unready(client, "schema_mismatch")
        with migration_engine.begin() as conn:
            conn.exec_driver_sql("DELETE FROM alembic_version")
        assert_unready(client, "schema_mismatch")


def test_ready_reports_unavailable_connection_without_exposing_address(app_, monkeypatch, caplog):
    with socket.socket() as unused_port, TestClient(app_) as client:
        unused_port.bind(("127.0.0.1", 0))
        offline = create_engine(session.engine().url.set(host="127.0.0.1", port=unused_port.getsockname()[1]))
        with monkeypatch.context() as patch:
            patch.setattr(session, "engine", lambda: offline)
            assert_unready(client, "database_unavailable")
            assert client.get("/api/health").status_code == 200
        assert "db.readiness_failed" in [r.getMessage() for r in caplog.records]
        assert client.get("/api/ready").status_code == 200
