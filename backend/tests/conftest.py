"""Общая тестовая среда: отдельная PostgreSQL 16 и собственная схема на каждый прогон.

Backend работает только с PostgreSQL (ADR 0002), поэтому и тесты идут на настоящем сервере. Адрес
берётся из обязательного TEST_DATABASE_URL (окружение или .env) — без подстановки рабочего DATABASE_URL
и переменных PG*, чтобы прогон не мог случайно попасть в рабочую базу. Внутри этой БД каждый прогон
создаёт новую схему и делает её единственной в search_path своих соединений: чужие таблицы не читаются
и не меняются, демо-данные засеваются заново, а в конце удаляется только созданная схема.
"""

import os
import sys
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from sqlalchemy import URL, create_engine, event, make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import close_all_sessions
from sqlalchemy.pool import NullPool
from sqlalchemy.schema import CreateSchema, DropSchema

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

PASSWORD = "test-password-123"

# Заполняются в pytest_configure, до импорта модулей приложения тестами.
BASE_URL: URL | None = None
RUN_SCHEMA = ""


def _test_database_url() -> URL:
    """Разобрать TEST_DATABASE_URL; понятный отказ вместо тихого перехода на другую базу."""
    from app.core.config import database_url

    raw = (os.environ.get("TEST_DATABASE_URL") or "").strip()
    if not raw:
        raise pytest.UsageError("Укажите TEST_DATABASE_URL для отдельной тестовой базы PostgreSQL.")
    try:
        return make_url(database_url(raw))
    except (ArgumentError, ValueError):
        raise pytest.UsageError("Нужен корректный TEST_DATABASE_URL для PostgreSQL с драйвером psycopg.") from None


def _schema_url(schema: str) -> URL:
    """Пул приложения и Alembic работают в схеме текущего прогона."""
    options = " ".join(filter(None, [BASE_URL.query.get("options"), f"-csearch_path={schema}"]))
    return BASE_URL.update_query_dict({"options": options})


def _schema_name(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


@contextmanager
def _schema(name: str) -> Iterator[URL]:
    """Создать пустую схему, выдать её адрес и удалить только её."""
    admin = create_engine(BASE_URL, poolclass=NullPool)
    with admin.begin() as conn:
        conn.execute(CreateSchema(name))
    try:
        yield _schema_url(name)
    finally:
        with admin.begin() as conn:
            conn.exec_driver_sql("SET LOCAL lock_timeout = '10s'")
            conn.execute(DropSchema(name, cascade=True))
        admin.dispose()


def pytest_configure(config):
    """Проверить тестовую БД и выставить окружение до того, как тесты импортируют приложение."""
    global BASE_URL, RUN_SCHEMA
    BASE_URL = _test_database_url()
    RUN_SCHEMA = _schema_name("raduga_test")
    # Приложение и Alembic берут адрес из DATABASE_URL; здесь он всегда указывает на схему прогона.
    os.environ["DATABASE_URL"] = _schema_url(RUN_SCHEMA).render_as_string(hide_password=False)
    os.environ["AI_PROVIDER"] = "disabled"
    # У общей схемы есть архив учебных смен. Тесты ручной очереди запускают только свои задания.
    os.environ["IMPORT_AUTO_ASSESS"] = "false"
    # Фоновых исполнителей в тестах нет: оценки выполняет фикстура assessment_worker, часы прогонов
    # двигаются вручную (emulator.advance) или шагом SimulationRunner — детерминированно.
    os.environ["DEMO_PASSWORD"] = PASSWORD


def _migrate():
    from alembic import command
    from alembic.config import Config

    cfg = Config(str(BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    command.upgrade(cfg, "head")


@pytest.fixture(scope="session", autouse=True)
def database():
    """Схема прогона: миграции Alembic, демо-организация, учебные CSV и вторая компания."""
    from app.db import session as dbmod
    from app.demo.seed import import_fixtures, seed_demo
    from tools.seed_test_org import seed_test_org

    with _schema(RUN_SCHEMA):
        dbmod.configure(os.environ["DATABASE_URL"])
        try:
            _migrate()
            seed_demo(PASSWORD)
            import_fixtures()
            seed_test_org(PASSWORD)
            yield
        finally:
            close_all_sessions()
            dbmod.engine().dispose()


@pytest.fixture
def capture_sql():
    """Собирает SQL без значений параметров только во время проверяемой операции."""
    from app.db.session import engine

    @contextmanager
    def capture():
        statements: list[str] = []

        def record(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement.lower())

        db_engine = engine()
        event.listen(db_engine, "before_cursor_execute", record)
        try:
            yield statements
        finally:
            event.remove(db_engine, "before_cursor_execute", record)

    return capture


@pytest.fixture
def migration_engine(monkeypatch):
    """Пустая соседняя схема той же тестовой БД: Alembic ходит по ревизиям только в ней.

    Подменяется db.engine — именно его вызывает migrations/env.py. Схема прогона не затрагивается.
    """
    from app.db import session as dbmod

    with _schema(_schema_name("raduga_migration")) as url:
        engine = create_engine(url, poolclass=NullPool)
        monkeypatch.setattr(dbmod, "engine", lambda: engine)
        try:
            yield engine
        finally:
            engine.dispose()


@pytest.fixture(scope="session")
def app_():
    from app.main import app

    return app


def login(app, username: str):
    from fastapi.testclient import TestClient

    c = TestClient(app)
    r = c.post("/api/v1/auth/login", json={"username": username, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return c


@pytest.fixture
def as_user(app_):
    return lambda username: login(app_, username)


@pytest.fixture
def fake_model(monkeypatch):
    """Подмена порта модели с записью отправленных данных, общая для трёх предметных модулей."""
    import json
    from unittest.mock import Mock

    from app.llm import provider
    from app.llm.port import ModelReply

    def install(output):
        def generate(**request):
            data = output(request["payload"]) if callable(output) else output
            return ModelReply(data, json.dumps(data, ensure_ascii=False), "fixture", "fixture-request")

        model = Mock()
        model.generate.side_effect = generate
        monkeypatch.setattr(provider, "get_model", lambda: model)
        return model

    return install


@pytest.fixture
def assessment_worker():
    """Настоящая операция исполнителя оценок (как в `python -m app.investigations.worker --once`).

    API только ставит оценку в очередь; тест сам вызывает исполнителя, когда хочет получить итог.
    Перед тестом незавершённые оценки прежних тестов закрываются, чтобы исполнитель не взял чужие.
    """
    from sqlalchemy import update

    from app.db.models.investigations import CauseAssessment
    from app.db.session import session_factory
    from app.investigations.worker import run_pending

    with session_factory().begin() as db:
        db.execute(
            update(CauseAssessment)
            .where(CauseAssessment.status == "running")
            .values(status="error", lease_token=None, lease_until=None)
        )
    return run_pending
