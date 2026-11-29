"""Подключение к БД: движок SQLAlchemy, фабрика сессий и тип времени UTCDateTime.

Локально по умолчанию — файл SQLite, на сервере — PostgreSQL; URL берётся из DATABASE_URL
(см. docs/architecture/adr/0002-sqlite-dev-postgresql-prod.md). Время хранится только в UTC
и только с часовым поясом; перевод в Asia/Almaty — задача слоя отображения.
Модели — в models.py, схема меняется только миграциями Alembic.
"""

from __future__ import annotations

from collections.abc import Iterator
from datetime import UTC, datetime

from sqlalchemy import DateTime, create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker
from sqlalchemy.types import TypeDecorator

from .config import get_settings


class UTCDateTime(TypeDecorator):
    """Хранит момент в UTC и всегда возвращает aware datetime (SQLite не хранит смещение).

    «Наивное» время без пояса отклоняется при записи: иначе ошибка всплыла бы потом сдвигом на 5 часов.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime is not allowed")
        value = value.astimezone(UTC)
        if dialect.name == "sqlite":
            return value.replace(tzinfo=None)  # SQLite хранит без смещения: пишем «наивное» время, но уже в UTC
        return value

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=UTC)  # из SQLite: записано в UTC при process_bind_param
        return value.astimezone(UTC)


class Base(DeclarativeBase):
    """Базовый класс декларативных моделей (models.py)."""


def utcnow() -> datetime:
    """Текущий момент в UTC с часовым поясом — единый источник «сейчас» для записи в БД."""
    return datetime.now(UTC)


_engine = None
_SessionLocal: sessionmaker[Session] | None = None


def configure(url: str | None = None):
    """Создаёт движок и фабрику сессий для url (по умолчанию — из настроек); тесты передают тестовую БД."""
    global _engine, _SessionLocal
    url = url or get_settings().database_url
    kwargs = {}
    if url.startswith("sqlite"):
        # Соединения берут разные потоки (пул FastAPI и фоновый движок эмулятора), а не только создавший.
        kwargs["connect_args"] = {"check_same_thread": False}
    _engine = create_engine(url, **kwargs)
    if url.startswith("sqlite"):

        @event.listens_for(_engine, "connect")
        def _fk_on(dbapi_conn, _):  # pragma: no cover - инфраструктура
            # В SQLite внешние ключи по умолчанию выключены — включаем на каждом соединении.
            cur = dbapi_conn.cursor()
            cur.execute("PRAGMA foreign_keys=ON")
            cur.close()

    # expire_on_commit=False: объекты остаются читаемыми после commit — ответ API собирается уже после него.
    _SessionLocal = sessionmaker(bind=_engine, expire_on_commit=False)
    return _engine


def engine():
    """Движок БД; при первом обращении настраивается из переменных окружения."""
    if _engine is None:
        configure()
    return _engine


def session_factory() -> sessionmaker[Session]:
    """Фабрика сессий для кода вне запроса (фоновый движок, seed, старт приложения)."""
    if _SessionLocal is None:
        configure()
    return _SessionLocal


def get_db() -> Iterator[Session]:
    """Зависимость FastAPI: одна сессия на запрос, закрывается после ответа."""
    db = session_factory()()
    try:
        yield db
    finally:
        db.close()
