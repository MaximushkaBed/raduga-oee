"""Полная схема для Alembic. Импорт модуля моделей регистрирует его таблицы в SQLAlchemy."""

from sqlalchemy import MetaData

from app.db.base import Base
from app.db.models import accounts, equipment, forecasts, investigations, shifts, simulation, sources  # noqa: F401


def model_metadata() -> MetaData:
    """Вернуть схему всех семи групп таблиц для сравнения и миграций."""
    return Base.metadata
