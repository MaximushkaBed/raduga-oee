"""Подключение SQLAlchemy и границы жизни сессии запроса."""

from collections.abc import Iterator

from fastapi import Request
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import database_url
from app.db.metadata import model_metadata

_engine = None
_SessionLocal: sessionmaker[Session] | None = None


def configure(url: str | None = None):
    """Создаёт движок и фабрику сессий для url (по умолчанию — из настроек); тесты передают тестовую БД."""
    global _engine, _SessionLocal
    model_metadata()
    _engine = create_engine(database_url(url))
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


def get_db(request: Request) -> Iterator[Session]:
    """Чтение видит один снимок БД на весь ответ, включая проверку прав и составные отчёты."""
    db = session_factory()()
    try:
        if request.method in {"GET", "HEAD"}:
            # Устанавливаем уровень до первого SELECT: фоновый тик может завершиться во время сборки отчёта.
            db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        yield db
    finally:
        db.close()
