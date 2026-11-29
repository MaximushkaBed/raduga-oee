"""Выбор адаптера по конфигурации сервера."""

from app.core.config import get_settings
from app.llm.adapters.openai import OpenAIAdapter
from app.llm.port import ModelError, StructuredModel


def get_model() -> StructuredModel:
    """Подключить выбранный провайдер в момент запроса к модели."""
    settings = get_settings()
    if settings.ai_provider != "openai":
        raise ModelError("not_configured", "Подключение модели не настроено.")
    return OpenAIAdapter(settings.ai_model, settings.ai_effort)
