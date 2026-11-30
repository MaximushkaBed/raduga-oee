"""OpenAI Responses API. Промпт, схема и допустимые свидетельства принадлежат вызывающему модулю."""

import json
import os

import openai

from app.llm.port import ModelError, ModelReply

_STATUS_ERRORS = {
    401: ("auth_failed", "Ключ модели не принят провайдером."),
    403: ("permission_denied", "У ключа нет доступа к модели."),
    404: ("model_not_found", "Запрошенная модель недоступна."),
    429: ("rate_limited", "Превышен лимит запросов к модели. Повторите позже."),
}


class OpenAIAdapter:
    """Переводит структурированный запрос и ошибки OpenAI в контракт сервиса."""

    def __init__(self, model: str, effort: str):
        self.model = model
        self.effort = effort

    @staticmethod
    def has_key() -> bool:
        """Задан ли ключ на сервере. Без сетевого запроса: принятие ключа проверит первый вызов модели."""
        return bool(os.getenv("OPENAI_API_KEY", "").strip())

    def generate(self, *, name: str, schema: dict, instructions: str, payload: dict, max_tokens: int) -> ModelReply:
        """Получить JSON и идентификатор запроса. Отказ или обрыв нельзя использовать как результат."""
        key = os.getenv("OPENAI_API_KEY", "").strip()
        if not key:
            raise ModelError("not_configured", "На сервере не задан OPENAI_API_KEY.")
        try:
            with openai.OpenAI(api_key=key, timeout=35.0, max_retries=0) as client:
                response = client.responses.create(
                    model=self.model,
                    instructions=instructions,
                    input=json.dumps(payload, ensure_ascii=False),
                    reasoning={"effort": self.effort},
                    max_output_tokens=max_tokens,
                    text={"format": {"type": "json_schema", "name": name, "schema": schema, "strict": True}},
                    store=False,
                )
        except openai.APIStatusError as exc:
            code, message = _STATUS_ERRORS.get(exc.status_code, ("provider_error", "Ошибка провайдера модели."))
            raise ModelError(code, message, request_id=exc.request_id) from exc
        except openai.APIConnectionError as exc:
            raise ModelError("connection_error", "Соединение с провайдером модели прервано.") from exc
        except openai.OpenAIError as exc:
            raise ModelError("provider_error", "Не удалось получить ответ модели.") from exc

        request_id = response._request_id
        if (
            response.status == "incomplete"
            and getattr(response.incomplete_details, "reason", None) == "max_output_tokens"
        ):
            raise ModelError("truncated", "Ответ модели оборван по лимиту токенов.", request_id=request_id)
        if response.status != "completed":
            raise ModelError("provider_error", "Модель не завершила ответ.", request_id=request_id)
        if any(part.type == "refusal" for msg in response.output if msg.type == "message" for part in msg.content):
            raise ModelError("refusal", "Модель отказалась выполнить запрос.", request_id=request_id)
        text = response.output_text
        try:
            data = json.loads(text)
        except (TypeError, ValueError) as exc:
            raise ModelError("invalid_output", "Ответ модели не является JSON.", text, request_id) from exc
        return ModelReply(data, text, response.model, request_id)
