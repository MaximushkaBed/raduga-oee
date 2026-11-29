"""Маршруты смен: список смен источника, разбор смены, эпизоды замедления и сводка руководителя за день."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import AwareDatetime
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.session import get_db, session_factory
from app.reporting import overview as shift_overview
from app.reporting import shift_analysis
from app.shifts import queries as shift_queries
from app.sources import queries as source_queries

router = APIRouter(prefix=API_PREFIX)
REVISION_CHECK_SECONDS = 2


@router.get("/organizations/{org_slug}/shifts")
def shifts(
    source: str,
    machine: str | None = None,
    until: AwareDatetime | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Список смен источника. Право production.read; в список попадают только станки из области."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    return {"data": shift_analysis.list_shifts(db, ctx, src, machine, until)}


@router.get("/organizations/{org_slug}/shifts/{shift_id}/analysis")
def analysis(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Разбор смены: показатели, основания OEE, эпизоды, остановки. Право production.read на станок."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    return shift_analysis.shift_analysis(db, ctx, shift)


@router.get("/organizations/{org_slug}/shifts/{shift_id}/episodes/{index}")
def episode(shift_id: str, index: int, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Эпизод замедления смены по номеру (с 1). Право evidence.read на станок."""
    shift = shift_queries.get_shift(db, ctx, shift_id, permission="evidence.read")
    return shift_analysis.episode_detail(db, ctx, shift, index)


@router.get("/organizations/{org_slug}/overview")
def overview(
    source: str = "training-01",
    date: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Сводка руководителя за день по доступным станкам. Право production.read."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    return shift_overview.overview_summary(db, ctx, src, date)


def visible_revision(request: Request, org_slug: str, shift_id: str) -> int:
    """Читает версию и права из одного снимка. Между проверками соединение возвращается в пул."""
    with session_factory()() as db:
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        ctx = refresh_org_context(request, db, org_slug)
        return shift_queries.get_shift(db, ctx, shift_id).telemetry_revision


@router.get("/organizations/{org_slug}/stream", response_class=EventSourceResponse)
async def shift_stream(
    request: Request, org_slug: str, shift_id: str, revision: int = Depends(visible_revision)
) -> AsyncIterator[ServerSentEvent]:
    """При подключении выдаёт ссылку на снимок, затем сигнализирует об изменении телеметрии выбранной смены."""
    data = {"shift_id": shift_id, "href": f"{API_PREFIX}/organizations/{org_slug}/shifts/{shift_id}/analysis"}
    # При переподключении снимок покрывает все пропущенные пачки, независимо от Last-Event-ID.
    yield ServerSentEvent(id=str(revision), event="snapshot", data=data)
    while True:
        await asyncio.sleep(REVISION_CHECK_SECONDS)
        try:
            current = await run_in_threadpool(visible_revision, request, org_slug, shift_id)
        except HTTPException as exc:
            if exc.status_code in {401, 403, 404}:
                return  # Доступ отозван: закроем поток до следующего события.
            raise
        if current != revision:
            revision = current
            yield ServerSentEvent(id=str(revision), event="telemetry.changed", data=data)
