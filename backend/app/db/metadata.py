"""Полная схема для Alembic. Импорт модуля моделей регистрирует его таблицы в SQLAlchemy."""

from sqlalchemy import MetaData

from app.db.base import Base
from app.db.models import accounts, demo, equipment, forecasts, investigations, shifts, simulation, sources  # noqa: F401


def model_metadata() -> MetaData:
    """Вернуть схему всех групп таблиц для сравнения и миграций."""
    return Base.metadata
