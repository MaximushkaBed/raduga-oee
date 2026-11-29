"""Настройки приложения из переменных окружения; файл .env в корне репозитория читается при импорте.

Секреты (ключ модели, DEMO_PASSWORD) живут только в окружении или .env, которого нет в репозитории.
Значения по умолчанию подобраны для локального запуска «с нуля»: SQLite-файл в backend/, собранный
frontend в frontend/dist. Модуль только читает настройки и не проверяет их смысл.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = BACKEND_DIR.parent


def _load_dotenv() -> None:
    """Минимальный загрузчик .env: KEY=VALUE, без перезаписи уже заданных переменных.

    Порядок: корень репозитория, затем backend/; побеждает окружение, затем первый файл.
    Свой загрузчик вместо python-dotenv — чтобы не добавлять зависимость ради двадцати строк.
    """
    for path in (REPO_DIR / ".env", BACKEND_DIR / ".env"):
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_dotenv()


@dataclass(frozen=True)
class Settings:
    """Снимок настроек: БД, провайдер и модель ИИ, срок сессии (дни), cookie, пояс отображения, путь к SPA."""

    database_url: str
    ai_provider: str
    ai_model: str
    ai_effort: str
    session_days: int
    cookie_secure: bool
    display_tz: str
    frontend_dist: Path


def get_settings() -> Settings:
    """Читает окружение заново при каждом вызове (тесты меняют его); пустое значение = значение по умолчанию."""
    return Settings(
        database_url=os.environ.get("DATABASE_URL") or f"sqlite:///{(BACKEND_DIR / 'raduga.db').as_posix()}",
        ai_provider=(os.environ.get("AI_PROVIDER") or "anthropic"),
        ai_model=(os.environ.get("AI_MODEL") or "claude-opus-5-5"),
        ai_effort=(os.environ.get("AI_EFFORT") or "low"),
        session_days=int(os.environ.get("SESSION_DAYS") or "7"),
        cookie_secure=(os.environ.get("COOKIE_SECURE") or "false").lower() == "true",
        display_tz=(os.environ.get("DISPLAY_TZ") or "Asia/Almaty"),
        frontend_dist=Path(os.environ.get("FRONTEND_DIST", str(REPO_DIR / "frontend" / "dist"))),
    )
