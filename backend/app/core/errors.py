"""Единые ответы для отсутствующего объекта и запрещённого действия."""

from __future__ import annotations

from fastapi import HTTPException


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
