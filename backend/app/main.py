"""Сборка приложения FastAPI: маршруты, единый формат ошибок, жизненный цикл и раздача собранного SPA.

При старте анализы ИИ, оборванные прошлым процессом, помечаются прерванными, и запускается фоновый
движок эмулятора (выключается REPLAY_ENGINE=off), см. specs/backend/modules/experiments.md.
Frontend отдаётся тем же сервером: README.md.
HTTP-маршруты собирает app.api.router, а расчёты производственных показателей выполняет app.shifts.metrics.
"""

from __future__ import annotations

import logging
import os
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import IntegrityError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.router import router
from app.core.config import get_settings
from app.db.session import session_factory
from app.simulation.emulator import engine

from .observability import REQUEST_ID_HEADER, RequestLoggingMiddleware, configure_logging, log_event

APP_VERSION = "0.2.0"

# релиз сборки задаёт окружение (тег образа, коммит); без него — версия приложения
configure_logging(service="raduga-oee-backend", release=os.environ.get("RELEASE") or APP_VERSION)


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Старт: пометить оборванные анализы ИИ и запустить движок; остановка: остановить движок."""
    from app.investigations.assessments import interrupt_stale_assessments

    db = session_factory()()
    try:
        n = interrupt_stale_assessments(db, older_than=None)  # фоновые анализы прошлого процесса не продолжатся
        if n:
            log_event(logging.getLogger("raduga"), logging.WARNING, "assessment.interrupted", count=n)
    finally:
        db.close()
    if os.environ.get("REPLAY_ENGINE", "on") != "off":
        engine.start()  # продвигает прогоны эмулятора в фоне; состояние в БД, после рестарта продолжит
    yield
    engine.stop()


app = FastAPI(
    title="Радуга OEE", version=APP_VERSION, docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan
)
app.include_router(router)
# внутри ServerErrorMiddleware, снаружи обработчиков ошибок: видит итоговый статус каждого ответа
app.add_middleware(RequestLoggingMiddleware)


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


@app.exception_handler(StarletteHTTPException)
async def http_error(request: Request, exc: StarletteHTTPException):
    """HTTPException из кода — в единый формат; detail-словарь несёт code и текст для пользователя."""
    d = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    response = _error(request, exc.status_code, d.get("code", "error"), d.get("message", ""), d.get("details"))
    if exc.headers:
        response.headers.update(exc.headers)
    return response


@app.exception_handler(IntegrityError)
async def integrity_error(request: Request, exc: IntegrityError):
    # гонка двух одновременных записей упирается в уникальное ограничение БД: это конфликт, а не сбой сервера.
    # Текст exc.orig не пишем: в нём SQL и значения строки.
    log_event(logging.getLogger("raduga"), logging.INFO, "db.integrity_conflict", error_type=type(exc.orig).__name__)
    return _error(request, 409, "conflict", "Запись уже изменена другим запросом. Обновите данные и повторите.")


@app.exception_handler(Exception)
async def server_error(request: Request, _: Exception):
    """Необработанное исключение — 500 в едином формате, без текста ошибки.

    Starlette вызывает этот обработчик из ServerErrorMiddleware и затем пробрасывает исключение
    серверу; тип и стек уже записаны событием http.request.
    """
    return _error(request, 500, "internal_error", "Внутренняя ошибка сервера. Сообщите request_id поддержке.")


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    """Ошибка валидации запроса: только пути полей, без присланных значений."""
    return _error(
        request,
        422,
        "validation_error",
        "Некорректный запрос.",
        {"fields": [".".join(map(str, e["loc"])) for e in exc.errors()]},
    )


@app.get("/api/health")
def health():
    """Проверка живости процесса; БД не трогает."""
    return {"ok": True}


# Собранный frontend отдаётся тем же сервером (одна точка для демо-веба).
_dist = get_settings().frontend_dist
if (_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        """Статический файл сборки, иначе index.html — маршрутизацию страниц делает клиент."""
        if path.startswith("api/"):  # неизвестный API-маршрут — честный 404, а не страница SPA
            raise HTTPException(404, {"code": "not_found", "message": "Маршрут не найден."})
        # resolve + is_relative_to: путь вида ../../.env не выведет за пределы каталога сборки.
        candidate = (_dist / path).resolve()
        if path and candidate.is_relative_to(_dist.resolve()) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_dist / "index.html")
