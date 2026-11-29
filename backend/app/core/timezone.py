"""Время в ответах API: строка ISO 8601 и календарная дата в часовом поясе отображения.

В БД время хранится в UTC; пояс отображения — DISPLAY_TZ (по умолчанию Asia/Almaty, UTC+05:00).
"""

from __future__ import annotations

from datetime import datetime
from functools import lru_cache
from zoneinfo import ZoneInfo

from app.core.config import get_settings


@lru_cache
def _tz() -> ZoneInfo:
    """Часовой пояс отображения (DISPLAY_TZ). В БД время хранится в UTC."""
    return ZoneInfo(get_settings().display_tz)


def iso(dt: datetime | None) -> str | None:
    """Момент времени в ISO 8601 в поясе отображения; None остаётся None (неизвестно, а не «0»)."""
    return dt.astimezone(_tz()).isoformat() if dt else None


def _local_date(dt: datetime) -> str:
    """Календарная дата момента в поясе отображения (ГГГГ-ММ-ДД): смена 08:00 местного — это местный день."""
    return dt.astimezone(_tz()).date().isoformat()
