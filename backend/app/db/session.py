"""Подключение SQLAlchemy и границы жизни сессии запроса."""

from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import get_settings
from app.db.metadata import model_metadata

_engine = None
_SessionLocal: sessionmaker[Session] | None = None


def configure(url: str | None = None):
    """Создаёт движок и фабрику сессий для url (по умолчанию — из настроек); тесты передают тестовую БД."""
    global _engine, _SessionLocal
    model_metadata()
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


def begin_sqlite_write(db: Session) -> None:
    """В SQLite резервируем запись до чтения версии. Строчные блокировки берут сами запросы PostgreSQL."""
    connection = db.connection()
    if connection.dialect.name == "sqlite" and not connection.connection.driver_connection.in_transaction:
        connection.exec_driver_sql("BEGIN IMMEDIATE")
