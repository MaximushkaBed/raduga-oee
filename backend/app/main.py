"""Сборка приложения FastAPI: маршруты, единый формат ошибок, жизненный цикл и раздача собранного SPA.

При старте анализы ИИ, оборванные прошлым процессом, помечаются прерванными, и запускается фоновый
движок эмулятора (выключается REPLAY_ENGINE=off), см. docs/architecture/adr/0009-virtual-clock-no-future-leakage.md.
Frontend отдаётся тем же сервером: docs/architecture/adr/0012-spa-served-by-api-with-svg-charts.md.
Бизнес-логики здесь нет: маршруты — в api.py, расчёты — в services.py и metrics.py.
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

from .api import router
from .config import get_settings
from .db import session_factory
from .emulator import engine

logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(_: FastAPI):
    """Старт: пометить оборванные анализы ИИ и запустить движок; остановка: остановить движок."""
    from .services import interrupt_stale_assessments

    db = session_factory()()
    try:
        n = interrupt_stale_assessments(db, older_than=None)  # фоновые анализы прошлого процесса не продолжатся
        if n:
            logging.getLogger("raduga").warning("помечено прерванными анализов ИИ: %d", n)
    finally:
        db.close()
    if os.environ.get("REPLAY_ENGINE", "on") != "off":
        engine.start()  # продвигает прогоны эмулятора в фоне; состояние в БД, после рестарта продолжит
    yield
    engine.stop()


app = FastAPI(
    title="Радуга OEE", version="0.2.0", docs_url="/api/docs", openapi_url="/api/openapi.json", lifespan=lifespan
)
app.include_router(router)


def _error(status: int, code: str, message: str, details=None):
    """Единый формат ошибки API: {"error": {code, message, details}, "request_id"}."""
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "message": message, "details": details or {}}, "request_id": uuid.uuid4().hex},
    )


@app.exception_handler(HTTPException)
async def http_error(_: Request, exc: HTTPException):
    """HTTPException из кода — в единый формат; detail-словарь несёт code и текст для пользователя."""
    d = exc.detail if isinstance(exc.detail, dict) else {"code": "error", "message": str(exc.detail)}
    return _error(exc.status_code, d.get("code", "error"), d.get("message", ""), d.get("details"))


@app.exception_handler(IntegrityError)
async def integrity_error(_: Request, exc: IntegrityError):
    # гонка двух одновременных записей упирается в уникальное ограничение БД: это конфликт, а не сбой сервера
    logging.getLogger("raduga").info("integrity conflict: %s", exc.orig)
    return _error(409, "conflict", "Запись уже изменена другим запросом. Обновите данные и повторите.")


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    """Ошибка валидации запроса: только пути полей, без присланных значений."""
    return _error(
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
