"""Хранение времени в UTC и значения времени создания записей."""

from datetime import UTC, datetime

from sqlalchemy import DateTime
from sqlalchemy.types import TypeDecorator


class UTCDateTime(TypeDecorator):
    """Хранит момент в TIMESTAMPTZ и возвращает время со смещением UTC.

    «Наивное» время без пояса отклоняется при записи: иначе ошибка всплыла бы потом сдвигом на 5 часов.
    """

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime is not allowed")
        return value.astimezone(UTC)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.astimezone(UTC)


def utcnow() -> datetime:
    """Текущий момент в UTC с часовым поясом — единый источник «сейчас» для записи в БД."""
    return datetime.now(UTC)
