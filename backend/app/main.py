"""Сборка приложения FastAPI: маршруты, единый формат ошибок и раздача собранного SPA.

Процесс API не выполняет фоновой работы и не меняет чужие задания при старте: оценки причины
выполняет app.investigations.worker, виртуальные часы двигает app.simulation.runner — отдельные
процессы из того же образа (ADR-0015). Поэтому процессов API можно запустить несколько.
Frontend отдаётся тем же сервером: README.md.
Предметные модули определяют эндпоинты в routes.py. Здесь видны все подключённые роутеры.
"""

from __future__ import annotations

import logging
import os

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.accounts.routes import router as accounts_router
from app.core.config import get_settings
from app.core.errors import EXCEPTION_HANDLERS, not_found
from app.db.readiness import database_readiness
from app.demo.routes import router as demo_router
from app.demo.tours.routes import router as tours_router
from app.forecasts.routes import router as forecasts_router
from app.help.routes import router as help_router
from app.investigations.routes import router as investigations_router
from app.observability import RequestLoggingMiddleware, configure_logging, log_event
from app.reporting.routes import router as reporting_router
from app.simulation.routes import router as simulation_router
from app.sources.routes import router as sources_router
from app.sources.stream_routes import router as streams_router

APP_VERSION = "0.2.0"

# релиз сборки задаёт окружение (тег образа, коммит); без него — версия приложения
configure_logging(service="raduga-oee-backend", release=os.environ.get("RELEASE") or APP_VERSION)


app = FastAPI(
    title="Радуга OEE",
    version=APP_VERSION,
    docs_url="/api/docs",
    openapi_url="/api/openapi.json",
    exception_handlers=EXCEPTION_HANDLERS,
)
app.include_router(accounts_router)
app.include_router(reporting_router)
app.include_router(investigations_router)
app.include_router(sources_router)
app.include_router(streams_router)
app.include_router(simulation_router)
app.include_router(forecasts_router)
app.include_router(demo_router)
app.include_router(tours_router)
app.include_router(help_router)
# внутри ServerErrorMiddleware, снаружи обработчиков ошибок: видит итоговый статус каждого ответа
app.add_middleware(RequestLoggingMiddleware)


@app.get("/api/health")
def health():
    """Проверка живости процесса; БД не трогает."""
    return {"ok": True}


@app.get("/api/ready", responses={503: {"description": "PostgreSQL недоступен или требуется миграция."}})
def ready() -> dict[str, bool]:
    """Проверяет готовность БД для запросов текущей сборки. Доступно без авторизации."""
    problem = database_readiness()
    if problem:
        log_event(logging.getLogger("raduga"), logging.WARNING, "db.readiness_failed", error_code=problem)
        message = (
            "Версия схемы PostgreSQL отличается от версии приложения."
            if problem == "schema_mismatch"
            else "Не удалось прочитать состояние PostgreSQL."
        )
        raise HTTPException(503, {"code": problem, "message": message})
    return {"ok": True}


# Собранный frontend отдаётся тем же сервером (одна точка для демо-веба).
_dist = get_settings().frontend_dist
if (_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")

    @app.get("/{path:path}", include_in_schema=False)
    def spa(path: str):
        """Статический файл сборки, иначе index.html — маршрутизацию страниц делает клиент."""
        if path.startswith("api/"):  # неизвестный API-маршрут — честный 404, а не страница SPA
            raise not_found("Маршрут не найден.")
        # resolve + is_relative_to: путь вида ../../.env не выведет за пределы каталога сборки.
        candidate = (_dist / path).resolve()
        if path and candidate.is_relative_to(_dist.resolve()) and candidate.is_file():
            return FileResponse(candidate)
        return FileResponse(_dist / "index.html")
