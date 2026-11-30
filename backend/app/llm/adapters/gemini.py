"""Google Gemini (Generative Language API, REST). Промпт, схема и допустимые данные принадлежат вызывающему модулю.

SDK не нужен: один POST `models/{model}:generateContent` стандартной библиотекой (urllib) — без новых
зависимостей в образе сервера.
Структурированный ответ — `responseMimeType=application/json` и `responseJsonSchema`: Gemini возвращает
JSON по той же схеме, что получает адаптер OpenAI, поэтому предметные модули не знают, какой провайдер выбран.
Ключ передаётся заголовком `x-goog-api-key`, а не в адресе: адрес попадает в журналы прокси.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

from app.llm.port import ModelError, ModelReply

API_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
TIMEOUT_S = 60.0

_STATUS_ERRORS = {
    400: ("provider_error", "Провайдер модели отклонил запрос."),
    401: ("auth_failed", "Ключ модели не принят провайдером."),
    403: ("permission_denied", "У ключа нет доступа к модели."),
    404: ("model_not_found", "Запрошенная модель недоступна."),
    429: ("rate_limited", "Превышен лимит запросов к модели. Повторите позже."),
}

# Gemini понимает подмножество JSON Schema: служебные ключи strict-режима OpenAI ему не нужны.
_UNSUPPORTED_KEYS = {"additionalProperties", "$schema", "strict"}


def _schema(node):
    """Схема без ключей, которые Gemini не принимает; смысл (типы, обязательные поля, enum) сохраняется."""
    if isinstance(node, dict):
        return {k: _schema(v) for k, v in node.items() if k not in _UNSUPPORTED_KEYS}
    if isinstance(node, list):
        return [_schema(v) for v in node]
    return node


class GeminiAdapter:
    """Переводит структурированный запрос и ошибки Gemini в контракт сервиса (app.llm.port)."""

    def __init__(self, model: str, effort: str):
        self.model = model
        self.effort = effort

    @staticmethod
    def has_key() -> bool:
        """Задан ли ключ на сервере. Без сетевого запроса: принятие ключа проверит первый вызов модели."""
        return bool(os.getenv("GEMINI_API_KEY", "").strip())

    def generate(self, *, name: str, schema: dict, instructions: str, payload: dict, max_tokens: int) -> ModelReply:
        """Получить JSON по схеме. Отказ, обрыв по лимиту или не-JSON нельзя использовать как результат."""
        key = os.getenv("GEMINI_API_KEY", "").strip()
        if not key:
            raise ModelError("not_configured", "На сервере не задан GEMINI_API_KEY.")
        body = {
            "systemInstruction": {"parts": [{"text": instructions}]},
            "contents": [{"role": "user", "parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "responseJsonSchema": _schema(schema),
                # у моделей с размышлением лимит включает и размышление: даём запас, обрыв ловим ниже
                "maxOutputTokens": max(max_tokens, 8192),
                "temperature": 0.2,
            },
        }
        request = urllib.request.Request(
            API_URL.format(model=self.model),
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"x-goog-api-key": key, "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_S) as response:  # noqa: S310 — адрес фиксирован
                request_id = response.headers.get("x-request-id")
                raw = response.read()
        except urllib.error.HTTPError as exc:
            code, message = _STATUS_ERRORS.get(exc.code, ("provider_error", "Ошибка провайдера модели."))
            raise ModelError(code, message, request_id=exc.headers.get("x-request-id")) from exc
        except TimeoutError as exc:
            raise ModelError("connection_error", "Провайдер модели не ответил вовремя.") from exc
        except (urllib.error.URLError, OSError) as exc:
            raise ModelError("connection_error", "Соединение с провайдером модели прервано.") from exc
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise ModelError(
                "provider_error", "Провайдер модели вернул ответ не в JSON.", request_id=request_id
            ) from exc
        candidates = data.get("candidates") or []
        if not candidates:
            # промпт заблокирован фильтром: ответа нет, есть только причина
            raise ModelError("refusal", "Модель отказалась выполнить запрос.", request_id=request_id)
        candidate = candidates[0]
        finish = candidate.get("finishReason")
        if finish == "MAX_TOKENS":
            raise ModelError("truncated", "Ответ модели оборван по лимиту токенов.", request_id=request_id)
        if finish not in (None, "STOP"):
            raise ModelError("refusal", "Модель не завершила ответ.", request_id=request_id)
        # части с размышлением (thought=true) — не ответ
        text = "".join(
            part.get("text", "") for part in candidate.get("content", {}).get("parts", []) if not part.get("thought")
        )
        try:
            parsed = json.loads(text)
        except (TypeError, ValueError) as exc:
            raise ModelError("invalid_output", "Ответ модели не является JSON.", text, request_id) from exc
        return ModelReply(parsed, text, data.get("modelVersion") or self.model, request_id)
