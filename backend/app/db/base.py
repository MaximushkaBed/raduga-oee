"""Базовый класс ORM и генерация идентификаторов таблиц."""

import uuid

from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Общая метаинформация таблиц всех предметных модулей."""


def new_id() -> str:
    """Первичный ключ — случайный UUID4 строкой: id не выдаёт порядок и число записей."""
    return str(uuid.uuid4())
