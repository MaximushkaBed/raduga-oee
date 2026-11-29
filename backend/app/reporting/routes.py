"""Маршруты смен: список смен источника, разбор смены, эпизоды замедления и сводка руководителя за день."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import AwareDatetime
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.session import get_db
from app.reporting import overview as shift_overview
from app.reporting import shift_analysis
from app.shifts import queries as shift_queries
from app.sources import queries as source_queries

router = APIRouter(prefix=API_PREFIX)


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
