"""Объединяет предметные HTTP-маршруты под общим префиксом /api/v1."""

from __future__ import annotations

from fastapi import APIRouter

from app.accounts.routes import router as access_router
from app.demo.routes import router as demo_router
from app.forecasts.routes import router as forecasts_router
from app.investigations.routes import router as investigations_router
from app.shifts.routes import router as shifts_router
from app.simulation.routes import router as simulation_router
from app.sources.routes import router as sources_router
from app.sources.stream_routes import router as streams_router

router = APIRouter()

for _domain_router in (
    access_router,  # вход, профиль, возможности, участники, приглашения
    shifts_router,  # смены, разбор смены, эпизоды, сводка руководителя
    investigations_router,  # остановки, анализ ИИ, решения мастера, наблюдения
    sources_router,  # источники, исходные записи, импорт
    streams_router,  # приём событий от внешнего оборудования
    simulation_router,  # прогоны эмулятора и сценарии
    forecasts_router,  # прогнозы прогонов по сценарию
    demo_router,  # учебный вход мастером/администратором, только DEMO_MODE=on
):
    router.include_router(_domain_router)
