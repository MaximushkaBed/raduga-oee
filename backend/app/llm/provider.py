"""Выбор адаптера по конфигурации сервера."""

from app.core.config import ModelSettings
from app.llm.adapters.openai import OpenAIAdapter
from app.llm.port import ModelError, StructuredModel


def get_model() -> StructuredModel:
    """Подключить выбранный провайдер в момент запроса к модели."""
    settings = ModelSettings.from_env()
    if settings.ai_provider != "openai":
        raise ModelError("not_configured", "Подключение модели не настроено.")
    return OpenAIAdapter(settings.ai_model, settings.ai_effort)


def is_configured() -> bool:
    """Подключена ли модель на этом стенде: выбран известный провайдер и задан его ключ.

    Только для интерфейса (кнопки «ИИ объясняет»): сеть не трогаем, отказ провайдера вернёт сам вызов.
    """
    return ModelSettings.from_env().ai_provider == "openai" and OpenAIAdapter.has_key()
