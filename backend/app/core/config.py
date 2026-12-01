"""Настройки приложения из переменных окружения; файл .env в корне репозитория читается при импорте.

Секреты (ключ модели, DEMO_PASSWORD) живут только в окружении или .env, которого нет в репозитории.
Для PostgreSQL используются DATABASE_URL или параметры подключения Compose.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import URL, make_url

API_PREFIX = "/api/v1"
BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BACKEND_DIR.parent
CONTRACTS_DIR = REPO_DIR / "spec" / "contracts"
PARTICIPANT_DIR = REPO_DIR / "spec" / "data" / "participant"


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


DEFAULT_MODELS = {"openai": "gpt-5-mini", "gemini": "gemini-2.5-flash"}


@dataclass(frozen=True)
class ModelSettings:
    """Настройки анализатора доступны и для автономного прогона без БД."""

    ai_provider: str
    ai_model: str
    ai_effort: str

    @classmethod
    def from_env(cls) -> ModelSettings:
        """Читает текущую конфигурацию без ключа доступа."""
        provider = os.getenv("AI_PROVIDER") or "openai"
        # модель по умолчанию — своя у каждого провайдера: имя модели OpenAI Gemini не поймёт
        model = os.getenv("AI_MODEL") or DEFAULT_MODELS.get(provider, "gpt-5-mini")
        return cls(provider, model, os.getenv("AI_EFFORT") or "low")


@dataclass(frozen=True)
class Settings:
    """Снимок настроек сервера и модели."""

    database_url: str
    ai_provider: str
    ai_model: str
    ai_effort: str
    stream_auto_assess: bool
    import_auto_assess: bool
    session_days: int
    cookie_secure: bool
    display_tz: str
    frontend_dist: Path


def database_url(url: str | None = None) -> str:
    """Адрес PostgreSQL для SQLAlchemy. В Compose пароль передаётся отдельно и может содержать спецсимволы."""
    configured_url = url or os.environ.get("DATABASE_URL")
    if configured_url:
        parsed = make_url(configured_url)
        if parsed.drivername not in {"postgresql", "postgresql+psycopg"}:
            raise ValueError("Для бэкенда нужен DATABASE_URL PostgreSQL с драйвером psycopg.")
        return parsed.set(drivername="postgresql+psycopg").render_as_string(hide_password=False)
    if host := os.environ.get("PGHOST"):
        return URL.create(
            "postgresql+psycopg",
            username=os.environ["PGUSER"],
            password=os.environ.get("PGPASSWORD"),
            host=host,
            port=int(os.environ.get("PGPORT", "5432")),
            database=os.environ["PGDATABASE"],
        ).render_as_string(hide_password=False)
    raise RuntimeError("Укажите DATABASE_URL PostgreSQL или PGHOST, PGUSER и PGDATABASE.")


def get_settings() -> Settings:
    """Читает окружение заново при каждом вызове (тесты меняют его); пустое значение = значение по умолчанию."""
    model = ModelSettings.from_env()
    return Settings(
        database_url=database_url(),
        ai_provider=model.ai_provider,
        ai_model=model.ai_model,
        ai_effort=model.ai_effort,
        stream_auto_assess=(os.getenv("STREAM_AUTO_ASSESS") or "true").strip().lower() in {"true", "1", "on", "yes"},
        import_auto_assess=(os.getenv("IMPORT_AUTO_ASSESS") or "true").strip().lower() in {"true", "1", "on", "yes"},
        session_days=int(os.environ.get("SESSION_DAYS") or "7"),
        cookie_secure=(os.environ.get("COOKIE_SECURE") or "false").lower() == "true",
        display_tz=(os.environ.get("DISPLAY_TZ") or "Asia/Almaty"),
        frontend_dist=Path(os.environ.get("FRONTEND_DIST", str(REPO_DIR / "frontend" / "dist"))),
    )
