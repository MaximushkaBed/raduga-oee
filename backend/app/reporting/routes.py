"""Чтение производственных отчётов и подписка на обновления открытой карточки."""

from __future__ import annotations

import asyncio
import logging
from collections.abc import AsyncIterator
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, Response
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import AwareDatetime
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.session import get_db, session_factory
from app.forecasts.schemas import ArchiveCheckOut
from app.investigations.review import ShiftReview
from app.observability.formatter import log_event
from app.reporting import analytics_report, report_docx, screen_explanations, shift_analysis
from app.reporting import overview as shift_overview
from app.reporting import search as production_search
from app.reporting.correlations import correlation_report
from app.reporting.dashboard import analytics_dashboard
from app.reporting.explanations import answer_offline, no_history
from app.reporting.forecast_check import archive_forecast_check
from app.reporting.machine_explanation import MachineSnapshot
from app.reporting.machine_history import machine_history, visible_machine
from app.reporting.machine_outlook import machine_outlook
from app.reporting.report_docx import DOCX_MEDIA
from app.reporting.schemas import (
    AnalyticsDashboard,
    AnalyticsReport,
    CorrelationReport,
    CyclePage,
    CyclePageQuery,
    EpisodeList,
    MachineExplanation,
    MachineHistory,
    OutlookReport,
    RecoveryPair,
    RecoveryReport,
    ScreenExplanation,
    SearchQuery,
    SearchResponse,
    ShiftAnalysisReport,
    SourceDetail,
    StreamTarget,
    TimeWindow,
)
from app.reporting.shift_workbook import XLSX_MEDIA, ShiftWorkbook
from app.reporting.source_detail import source_detail
from app.reporting.subscriptions import Snapshot, read_snapshot
from app.shifts import queries as shift_queries
from app.shifts.comparison import ComparisonUnavailable, ShiftRecovery
from app.sources import queries as source_queries

router = APIRouter(prefix=API_PREFIX)
REVISION_CHECK_SECONDS = 2
logger = logging.getLogger(__name__)


@router.get("/organizations/{org_slug}/search", response_model=SearchResponse)
def search(
    query: Annotated[SearchQuery, Query()], ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Найти доступные станки, смены, остановки и опубликованные сценарии в текущей организации."""
    return production_search.search(db, ctx, query)


@router.get("/organizations/{org_slug}/sources/{source}", response_model=SourceDetail)
def source_card(source: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка источника. Состав загрузки, число доступных строк и интервалы без связи."""
    if not ctx.can_any("sources.metadata.read"):
        raise forbidden("Нет доступа к источникам.")
    return source_detail(db, ctx, source_queries.get_source(db, ctx, source))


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


@router.get("/organizations/{org_slug}/shifts/{shift_id}/analysis", response_model=ShiftAnalysisReport)
def analysis(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Разбор смены: показатели, основания OEE, эпизоды, остановки. Право production.read на станок."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    return shift_analysis.shift_analysis(db, ctx, shift)


@router.post("/organizations/{org_slug}/shifts/{shift_id}/plan-options", response_model=RecoveryReport)
def plan_options(
    shift_id: str, body: RecoveryPair, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Сравнить два варианта выпуска без записи. Требуется production.read на станок."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    confirmed = ShiftReview.for_shift(db, shift.id).confirmed_categories()
    try:
        model = ShiftRecovery.from_shift(shift_queries.shift_input(db, shift), set(confirmed))
        variants = [model.estimate(v.stop_percent, v.pace_percent) for v in body.variants]
    except ComparisonUnavailable as exc:
        log_event(logger, logging.INFO, "shift.plan_options", shift_id=shift.id, outcome=exc.code)
        message = (
            "Для оценки нужна завершённая смена с полным покрытием и сводкой ОТК за всю смену."
            if exc.code == "incomplete_shift"
            else str(exc)
        )
        raise HTTPException(422, {"code": exc.code, "message": message}) from exc
    log_event(logger, logging.INFO, "shift.plan_options", shift_id=shift.id, outcome="calculated")
    return {
        "target_good": model.target_good,
        "original_good": model.good,
        "ideal_cycle_s": model.ideal_cycle_s,
        "active_cavities": model.cavities,
        "good_share": model.good_share,
        "confirmed_stop_seconds": model.confirmed_seconds,
        "slow_cycle_s": model.slow_cycle_s,
        "variants": variants,
    }


@router.get(
    "/organizations/{org_slug}/shifts/{shift_id}/accounting.xlsx",
    response_class=Response,
    responses={200: {"content": {XLSX_MEDIA: {"schema": {"type": "string", "format": "binary"}}}}},
)
def export_accounting(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Сменный итог и подтверждённые остановки в XLSX. Требует production.read на станок смены."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    try:
        report = shift_analysis.shift_accounting(db, ctx, shift)
        content = ShiftWorkbook(report).render()
    except Exception:
        log_event(logger, logging.ERROR, "shift.export", shift_id=shift_id, outcome="failed")
        raise
    filename = quote(f"Смена {report['context']['shift']}.xlsx", safe="")
    log_event(logger, logging.INFO, "shift.export", shift_id=shift_id, outcome="created")
    return Response(
        content,
        media_type=XLSX_MEDIA,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
            "Cache-Control": "private, no-store",
        },
    )


@router.get("/organizations/{org_slug}/shifts/{shift_id}/cycles", response_model=CyclePage)
def cycles(
    shift_id: str,
    page: Annotated[CyclePageQuery, Query()],
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Страница известных циклов по номеру. Границы интервала относятся к моменту завершения."""
    shift = shift_queries.get_shift(db, ctx, shift_id, permission="evidence.read")
    rows = shift_queries.cycle_page_rows(
        db, shift, start=page.start, end=page.end, cursor=page.cursor, limit=page.limit
    )
    return {
        "data": [shift_analysis.cycle_row(c) for c in rows[: page.limit]],
        "next_cursor": rows[page.limit - 1].cycle_no if len(rows) > page.limit else None,
    }


@router.get("/organizations/{org_slug}/shifts/{shift_id}/episodes", response_model=EpisodeList)
def episodes(
    shift_id: str,
    window: Annotated[TimeWindow, Query()],
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Серии замедлений с методикой; время окна отбирает пересекающиеся серии."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    return shift_analysis.list_episodes(db, shift, window.start, window.end)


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


@router.get("/organizations/{org_slug}/machines/{machine}/forecast-check", response_model=ArchiveCheckOut)
def machine_forecast_check(
    machine: str,
    source: str,
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Проверка прогноза по последним архивным сменам станка. Требуется production.read на станок."""
    equipment = visible_machine(db, ctx, machine)
    src = source_queries.get_source(db, ctx, source)
    if src.kind != "import":
        raise HTTPException(
            409, {"code": "archive_required", "message": "Выберите источник с импортированными сменами."}
        )
    return archive_forecast_check(db, equipment, src, limit)


@router.get("/organizations/{org_slug}/machines/{machine}/history", response_model=MachineHistory)
def machine_history_route(
    machine: Annotated[str, Path(min_length=1, max_length=64)],
    source: str,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """История станка в источнике: смены внахлёст, часы смены, находки. Право production.read на станок."""
    src = source_queries.get_source(db, ctx, source)
    return machine_history(db, ctx, src, machine)


@router.post("/organizations/{org_slug}/machines/{machine}/explanation", response_model=MachineExplanation)
def explain_machine(
    machine: Annotated[str, Path(min_length=1, max_length=64)],
    source: str,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Пояснить наблюдения последних смен источника. Нужны production.read и ai.ask на выбранный станок."""
    equipment = visible_machine(db, ctx, machine)
    ctx.require("ai.ask", machine)
    src = source_queries.get_source(db, ctx, source)
    snapshot = MachineSnapshot.read(db, equipment, src.id)
    if not snapshot.shifts:
        raise no_history("В источнике ещё нет смен этого станка.")
    return answer_offline(db, "machine", snapshot.explain)


@router.post("/organizations/{org_slug}/overview/explanation", response_model=ScreenExplanation)
def explain_day(
    source: str,
    date: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Пояснить сводку дня. В снимок входят только станки с production.read и ai.ask; таких нет — 403."""
    src = source_queries.get_source(db, ctx, source)
    snapshot = screen_explanations.day_snapshot(db, ctx, src, date)
    return answer_offline(db, "day", snapshot.explain)


@router.post("/organizations/{org_slug}/shifts/{shift_id}/explanation", response_model=ScreenExplanation)
def explain_shift(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Пояснить разбор смены. production.read на станок (иначе 404) и ai.ask (иначе 403)."""
    shift = shift_queries.get_shift(db, ctx, shift_id)
    ctx.require("ai.ask", shift.machine.external_id)
    snapshot = screen_explanations.shift_snapshot(db, ctx, shift)
    return answer_offline(db, "shift", snapshot.explain)


@router.get("/organizations/{org_slug}/outlook", response_model=OutlookReport)
def outlook(
    source: str,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Прогноз следующей смены по фактическим сменам каждого станка. Право production.read; чужой станок — 404."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    return machine_outlook(db, ctx, src, machine)


@router.post("/organizations/{org_slug}/analytics/report", response_model=AnalyticsReport)
def analytics_report_route(
    source: str,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Отчёт ИИ по аналитике: факты сервера и текст модели с проверкой чисел. Права — как у пояснения."""
    src = source_queries.get_source(db, ctx, source)
    snapshot = analytics_report.report_snapshot(db, ctx, src, machine)
    return answer_offline(db, "analytics_report", snapshot.write)


@router.post("/organizations/{org_slug}/analytics/report.docx")
def analytics_report_docx(
    narrative: analytics_report.ReportNarrative,
    source: str,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    model: Annotated[str, Query(min_length=1, max_length=120)] = "ИИ",
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Тот же отчёт в Word. Модель повторно не вызывается: текст из окна сверяется с текущими данными.

    Если за это время данные изменились и в тексте есть число, которого больше нет, — 409: документ
    с устаревшими цифрами под свежими таблицами вводил бы в заблуждение.
    """
    src = source_queries.get_source(db, ctx, source)
    snapshot = analytics_report.report_snapshot(db, ctx, src, machine)
    if analytics_report.foreign_numbers(narrative, snapshot.facts):
        raise HTTPException(409, {"code": "report_stale", "message": "Данные изменились — соберите отчёт заново."})
    report = {"facts": snapshot.facts, "narrative": narrative.model_dump(), "model": model}
    body = report_docx.build_docx(report, snapshot.board)
    log_event(logger, logging.INFO, "analytics.report_docx", source_id=src.id, outcome="created")
    name = f"Отчёт аналитики {src.title}{' · ' + machine if machine else ''}.docx"
    return Response(
        body,
        media_type=DOCX_MEDIA,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


@router.post("/organizations/{org_slug}/analytics/explanation", response_model=ScreenExplanation)
def explain_analytics(
    source: str,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Пояснить дашборд аналитики. Станки — с production.read и ai.ask; чужой станок в фильтре — 404."""
    src = source_queries.get_source(db, ctx, source)
    snapshot = screen_explanations.analytics_snapshot(db, ctx, src, machine)
    return answer_offline(db, "analytics", snapshot.explain)


@router.get("/organizations/{org_slug}/analytics/dashboard", response_model=AnalyticsDashboard)
def dashboard(
    source: str,
    include_unreviewed: bool = False,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Дашборд аналитики источника. Право production.read; станки — из области, чужой станок — 404."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    return analytics_dashboard(db, ctx, src, machine, include_unreviewed=include_unreviewed)


@router.get("/organizations/{org_slug}/analytics/correlations", response_model=CorrelationReport)
def correlations(
    source: str,
    machine: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    include_shifts: bool = False,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Матрица корреляций показателей полных смен источника. Право production.read; станки — из области."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    return correlation_report(db, ctx, src, machine, include_shifts=include_shifts)


def visible_snapshot(request: Request, org_slug: str, target: StreamTarget) -> Snapshot:
    """Читает версию и права из одного снимка. Между проверками соединение возвращается в пул."""
    with session_factory()() as db:
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        ctx = refresh_org_context(request, db, org_slug)
        return read_snapshot(db, ctx, target)


def open_subscription(
    request: Request, org_slug: str, target: Annotated[StreamTarget, Query()]
) -> tuple[StreamTarget, Snapshot]:
    """Проверяет доступ до отправки заголовков SSE, когда ещё можно вернуть HTTP-ошибку."""
    return target, visible_snapshot(request, org_slug, target)


@router.get(
    "/organizations/{org_slug}/stream",
    response_class=EventSourceResponse,
    # Опубликованный идентификатор операции используют клиенты, сгенерированные по OpenAPI.
    operation_id="shift_stream_api_v1_organizations__org_slug__stream_get",
)
async def resource_stream(
    request: Request, org_slug: str, subscription: tuple[StreamTarget, Snapshot] = Depends(open_subscription)
) -> AsyncIterator[ServerSentEvent]:
    """Обновления выбранной смены, остановки, очереди или прогона. При подключении выдаёт ссылку на снимок.

    В очереди импорта и внешнего потока событие proposals.changed сообщает в том числе о появлении остановки,
    постановке первичной оценки и завершении анализа в пределах доступных смен.
    """
    target, initial = subscription
    data = {**target.model_dump(mode="json", exclude_none=True), "href": initial.href}
    revision = initial.revision
    # При переподключении снимок покрывает все пропущенные изменения, независимо от Last-Event-ID.
    yield ServerSentEvent(id=str(revision), event="snapshot", data=data)
    while True:
        await asyncio.sleep(REVISION_CHECK_SECONDS)
        try:
            current = await run_in_threadpool(visible_snapshot, request, org_slug, target)
        except HTTPException as exc:
            if exc.status_code in {401, 403, 404}:
                return  # Доступ отозван: закроем поток до следующего события.
            raise
        if current.revision != revision:
            revision = current.revision
            yield ServerSentEvent(id=str(revision), event=current.change_event, data=data)
