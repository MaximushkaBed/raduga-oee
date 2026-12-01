"""Выбор адаптера по конфигурации сервера."""

from app.core.config import ModelSettings
from app.llm.adapters.gemini import GeminiAdapter
from app.llm.adapters.openai import OpenAIAdapter
from app.llm.port import ModelError, StructuredModel

# Провайдер → адаптер. Предметные модули зависят только от порта StructuredModel (AGENTS.md).
ADAPTERS = {"openai": OpenAIAdapter, "gemini": GeminiAdapter}


def get_model() -> StructuredModel:
    """Подключить выбранный провайдер в момент запроса к модели."""
    settings = ModelSettings.from_env()
    adapter = ADAPTERS.get(settings.ai_provider)
    if adapter is None:
        raise ModelError("not_configured", "Подключение модели не настроено.")
    return adapter(settings.ai_model, settings.ai_effort)


def is_configured() -> bool:
    """Подключена ли модель на этом стенде: выбран известный провайдер и задан его ключ.

    Экраны и авторазбор проверяют локальные настройки. Доступность сети проверяется при вызове модели.
    """
    adapter = ADAPTERS.get(ModelSettings.from_env().ai_provider)
    return adapter is not None and adapter.has_key()
