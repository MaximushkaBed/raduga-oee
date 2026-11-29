"""Контракт структурированного ответа. Проверку смысла полей выполняет предметный модуль."""

from dataclasses import dataclass
from typing import Any, Protocol


class ModelError(Exception):
    """Ошибка с кодом для интерфейса и идентификатором запроса для разбора у провайдера."""

    def __init__(self, code: str, message: str, raw_output: str | None = None, request_id: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.raw_output = raw_output
        self.request_id = request_id


@dataclass(frozen=True)
class ModelReply:
    """Разобранный ответ и его происхождение для истории оценок."""

    data: Any
    text: str
    model: str
    request_id: str | None


class StructuredModel(Protocol):
    """Порт для операций, которым нужен ответ модели по заданной JSON Schema."""

    def generate(self, *, name: str, schema: dict, instructions: str, payload: dict, max_tokens: int) -> ModelReply:
        """Получить полный ответ по схеме или поднять ModelError."""
        ...
