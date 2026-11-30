"""Единый HTTP-ответ на отклонённую команду мастера в рабочем и учебном контексте."""

from fastapi import HTTPException

from app.investigations.policy import DecisionError


def decision_http_error(exc: DecisionError) -> HTTPException:
    """Сохраняет код отказа и текущую ревизию для обновления карточки."""
    status = {
        "not_found": 404,
        "invalid_category": 422,
        "invalid_assessment": 422,
        "evidence_changed": 409,
        "version_conflict": 409,
        "idempotency_conflict": 409,
    }
    detail = {"code": exc.code, "message": str(exc)}
    if exc.current_version is not None:
        detail["details"] = {"current_version": exc.current_version}
    return HTTPException(status[exc.code], detail)
