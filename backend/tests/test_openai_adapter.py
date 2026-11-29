"""Проверка адаптера через настоящий SDK и локальный HTTP-транспорт без ключа провайдера."""

import json
from functools import partial

import httpx2
import openai
import pytest

from app.llm.adapters.openai import OpenAIAdapter
from app.llm.port import ModelError

_SCHEMA = {
    "type": "object",
    "properties": {"answer": {"type": "string"}},
    "required": ["answer"],
    "additionalProperties": False,
}


def generate():
    return OpenAIAdapter("test-model", "low").generate(
        name="check",
        instructions="Верни ответ.",
        payload={"shift": "S01"},
        schema=_SCHEMA,
        max_tokens=100,
    )


@pytest.fixture
def transport(monkeypatch):
    def install(status, response):
        requests = []

        def respond(request):
            requests.append(request)
            return httpx2.Response(status, json=response, headers={"x-request-id": "req-test"})

        http_client = httpx2.Client(transport=httpx2.MockTransport(respond))
        monkeypatch.setattr(
            openai, "OpenAI", partial(openai.OpenAI, http_client=http_client, base_url="https://example.test/v1")
        )
        monkeypatch.setenv("OPENAI_API_KEY", "test-only")
        return requests

    return install


def completed(content):
    return {
        "id": "resp-test",
        "object": "response",
        "model": "served-model",
        "status": "completed",
        "output": [
            {"type": "message", "id": "msg-test", "role": "assistant", "status": "completed", "content": [content]}
        ],
    }


def test_structured_response(transport):
    requests = transport(200, completed({"type": "output_text", "text": '{"answer":"ok"}', "annotations": []}))
    reply = generate()
    assert (reply.data, reply.model, reply.request_id) == ({"answer": "ok"}, "served-model", "req-test")
    (request,) = requests
    assert request.url.path == "/v1/responses"
    body = json.loads(request.content)
    assert body["model"] == "test-model" and body["reasoning"] == {"effort": "low"} and body["store"] is False
    assert json.loads(body["input"]) == {"shift": "S01"}
    assert body["text"]["format"] == {"type": "json_schema", "schema": _SCHEMA, "name": "check", "strict": True}


@pytest.mark.parametrize(
    ("status", "response", "code"),
    [
        (401, {"error": {"message": "private"}}, "auth_failed"),
        (429, {"error": {"message": "private"}}, "rate_limited"),
        (503, {"error": {"message": "private"}}, "provider_error"),
        (200, completed({"type": "refusal", "refusal": "private"}), "refusal"),
        (200, completed({"type": "output_text", "text": "incomplete json", "annotations": []}), "invalid_output"),
        (
            200,
            {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}, "output": []},
            "truncated",
        ),
    ],
)
def test_provider_errors(transport, status, response, code):
    requests = transport(status, response)
    with pytest.raises(ModelError) as info:
        generate()
    assert info.value.code == code and info.value.request_id == "req-test"
    assert "private" not in info.value.message and len(requests) == 1


def test_missing_key(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    with pytest.raises(ModelError) as info:
        generate()
    assert info.value.code == "not_configured"
