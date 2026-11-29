"""HTTP-ошибки сервиса и их представление для клиента. Все ответы об ошибке содержат request_id."""

from __future__ import annotations

import logging
import uuid

from fastapi import HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.observability import REQUEST_ID_HEADER, log_event


def not_found(what: str = "Объект не найден.") -> HTTPException:
    """Исключение 404 not_found для вызова через raise.

    Используется и для отсутствующего объекта, и для объекта чужой организации или вне области прав:
    ответ одинаковый, чтобы по нему нельзя было узнать о существовании объекта (ADR-0007).
    """
    return HTTPException(404, {"code": "not_found", "message": what})


def _version_conflict(message: str, details: dict | None = None) -> HTTPException:
    """409 version_conflict: запись изменилась после того, как клиент её прочитал."""
    body = {"code": "version_conflict", "message": message}
    if details is not None:
        body["details"] = details
    return HTTPException(409, body)


def forbidden(message: str) -> HTTPException:
    """403 forbidden: раздел или действие видны, но прав на них нет."""
    return HTTPException(403, {"code": "forbidden", "message": message})


def _error(request: Request, status: int, code: str, message: str, details=None):
    """Единый формат ошибки API: {"error": {code, message, details}, "request_id"}.

    request_id — тот же, что в заголовке X-Request-ID и в событии http.request: по нему поддержка
    находит запись в логах.
    """
    request_id = getattr(request.state, "request_id", None) or uuid.uuid4().hex
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "details": details or {}}, "request_id": request_id},
        headers={REQUEST_ID_HEADER: request_id},
    )


async def http_error(request: Request, exc: StarletteHTTPException):
    """HTTPException из кода — в единый формат; detail-словарь несёт code и текст для пользователя."""
    d = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    response = _error(request, exc.status_code, d.get("code", "error"), d.get("message", ""), d.get("details"))
    if exc.headers:
        response.headers.update(exc.headers)
    return response


async def integrity_error(request: Request, exc: IntegrityError):
    """Вернуть конфликт при нарушении ограничения целостности, например при одновременной записи."""
    # Текст exc.orig не пишем: в нём SQL и значения строки.
    log_event(logging.getLogger("raduga"), logging.INFO, "db.integrity_conflict", error_type=type(exc.orig).__name__)
    return _error(request, 409, "conflict", "Запись уже изменена другим запросом. Обновите данные и повторите.")


async def server_error(request: Request, _: Exception):
    """Необработанное исключение — 500 в едином формате, без текста ошибки.

    Starlette вызывает этот обработчик из ServerErrorMiddleware и затем пробрасывает исключение
    серверу; тип и стек уже записаны событием http.request.
    """
    return _error(request, 500, "internal_error", "Внутренняя ошибка сервера. Сообщите request_id поддержке.")


async def validation_error(request: Request, exc: RequestValidationError):
    """Ошибка валидации запроса: только пути полей, без присланных значений."""
    return _error(
        request,
        422,
        "validation_error",
        "Некорректный запрос.",
        {"fields": [".".join(map(str, e["loc"])) for e in exc.errors()]},
    )


EXCEPTION_HANDLERS = {
    StarletteHTTPException: http_error,
    RequestValidationError: validation_error,
    IntegrityError: integrity_error,
    Exception: server_error,
}
