"""Маршруты моделирования: прогоны эмулятора ТПА, поток событий станка и сценарии на 21 день.

Эмулятор и виртуальные часы — ADR-0008, ADR-0009; сценарии и прогоны по сценарию — ADR-0010.
Логика — в app/emulator.py, app/streaming.py и app/scenarios.py; здесь только транспорт и права.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from app.accounts.auth import OrgContext, org_context
from app.api import API_PREFIX
from app.core.errors import forbidden
from app.db.models.simulation import SimulationRun
from app.db.session import get_db
from app.shifts import queries as shift_queries
from app.simulation import emulator, scenarios
from app.simulation import runs as run_queries
from app.sources import queries as source_queries
from app.sources import streaming

router = APIRouter(prefix=API_PREFIX)


# =====================================================================================================
# Эмулятор ТПА и поток событий (ADR-0008, ADR-0009)
# =====================================================================================================


class RunIn(BaseModel):
    """Запуск воспроизведения смены-шаблона; speed — множитель виртуальных часов (×1, ×60, ×600, ×5000)."""

    template_shift_id: str
    speed: float = 600


class CommandIn(BaseModel):
    """Команда прогону: pause, resume, speed (с новым speed), next_shift, finish."""

    action: str
    speed: float | None = None


@router.post("/organizations/{org_slug}/runs", status_code=201)
def create_run(body: RunIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Запуск эмулятора по смене-шаблону. Права production.read на смену и runs.control_own на станок."""
    tpl = shift_queries.get_shift(db, ctx, body.template_shift_id)
    ctx.require("runs.control_own", tpl.machine.external_id)
    run = emulator.create_run(db, ctx.org, tpl, body.speed, ctx.user.id)
    return run_queries.run_dict(db, ctx, run)


@router.get("/organizations/{org_slug}/runs")
def list_runs(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Список прогонов эмулятора, новые сверху. Право scenarios.read; прогоны вне области скрыты."""
    if not ctx.can_any("scenarios.read"):
        raise forbidden("Нет доступа к сценариям.")
    out = []
    for run in db.scalars(
        select(SimulationRun)
        .where(SimulationRun.organization_id == ctx.org.id)
        .order_by(SimulationRun.created_at.desc())
    ):
        if ctx.can("scenarios.read", run_queries.run_machine(db, run)):
            out.append(run_queries.run_dict(db, ctx, run, with_feed=False))
    return {"data": out}


@router.get("/organizations/{org_slug}/runs/{run_id}")
def get_run(run_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка прогона с лентой событий. Право scenarios.read на станок прогона."""
    return run_queries.run_dict(db, ctx, run_queries.get_run(db, ctx, run_id))


@router.post("/organizations/{org_slug}/runs/{run_id}/commands")
def run_command(run_id: str, body: CommandIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Команда прогону (пауза, скорость, следующая смена…). Только владелец прогона с runs.control_own."""
    run = run_queries.get_run(db, ctx, run_id)
    if run.created_by != ctx.user.id or not ctx.can("runs.control_own", run_queries.run_machine(db, run)):
        raise forbidden("Управлять прогоном может только его владелец.")
    try:
        emulator.command(db, run, body.action, body.speed)
    except StaleDataError:
        # фоновый тик движка изменил прогон одновременно с командой (оптимистическая блокировка)
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Прогон изменился. Повторите команду."}
        ) from None
    return run_queries.run_dict(db, ctx, db.get(SimulationRun, run_id))


class StreamIn(BaseModel):
    """Пачка событий потока: {"type": ..., "row": {...}} в формате строк CSV."""

    events: list[dict]


@router.post("/organizations/{org_slug}/streams/{source}/events")
def stream_events(source: str, body: StreamIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Приём потока событий станка (формат строк CSV + state_change/shift_end). Право sources.import на станок."""
    src = source_queries.get_source(db, ctx, source)
    if src.kind != "stream":
        raise HTTPException(409, {"code": "source_not_stream", "message": "Этот источник не принимает поток событий."})
    # Право проверяется для каждого события до приёма: пачка не принимается частично.
    for ev in body.events:
        machine_ext = (ev.get("row") or {}).get("machine_id")
        ctx.require("sources.import", machine_ext)
    try:
        stats = streaming.ingest_events(db, ctx.org, src, body.events)
        db.commit()
    except streaming.StreamError as e:
        db.rollback()
        raise HTTPException(
            422, {"code": "event_rejected", "message": "Событие отклонено.", "details": e.as_dict()}
        ) from None
    return stats


# =====================================================================================================
# Сценарии и прогоны по сценарию (ADR-0010)
# =====================================================================================================


class DraftIn(BaseModel):
    """Новый черновик сценария: станок, длительность (дни), пресет графика и описание словами."""

    name: str = Field(max_length=120)
    machine_id: str
    duration_days: int = 21
    schedule: str = "day"
    description: str = Field(default="", max_length=2000)


class DraftPatchIn(BaseModel):
    """Частичное изменение черновика; schedule / baseline / effects сливаются с текущими значениями."""

    expected_revision: int
    name: str | None = Field(default=None, max_length=120)
    duration_days: int | None = None
    description: str | None = Field(default=None, max_length=2000)
    schedule: dict | None = None
    baseline: dict | None = None
    effects: dict | None = None


class ScenarioRunIn(BaseModel):
    """Запуск прогона по версии сценария; seed не задан — случайный; start_date — ГГГГ-ММ-ДД."""

    speed: float = 5000
    seed: int | None = None
    start_date: str | None = None


class ComparisonIn(BaseModel):
    """Расчёт «без замедлений»: смена и целевой цикл (секунды; не задан — идеальный)."""

    shift_id: str
    target_cycle_s: float | None = None


def _draft_out(db, d):
    return scenarios.draft_dict(db, d)


@router.get("/organizations/{org_slug}/machines/{machine_id}/baseline")
def machine_baseline(machine_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Действующий норматив станка из последней импортированной смены. Право scenarios.read на станок."""
    return scenarios.machine_baseline(db, ctx, machine_id)


@router.post("/organizations/{org_slug}/scenario-drafts", status_code=201)
def draft_create(body: DraftIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Создание черновика сценария с нормативом станка. Право scenarios.create на станок."""
    draft = scenarios.create_draft(
        db, ctx, body.name, body.machine_id, body.duration_days, body.schedule, body.description
    )
    return _draft_out(db, draft)


@router.get("/organizations/{org_slug}/scenario-drafts/{draft_id}")
def draft_get(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Черновик сценария с результатом проверки. Только владелец черновика."""
    return _draft_out(db, scenarios._draft(db, ctx, draft_id))


@router.post("/organizations/{org_slug}/scenario-drafts/{draft_id}/generate")
def draft_generate(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """ИИ переводит описание в условия; ошибка модели сохраняется в черновике. Только владелец черновика."""
    return _draft_out(db, scenarios.generate(db, ctx, draft_id))


@router.patch("/organizations/{org_slug}/scenario-drafts/{draft_id}")
def draft_patch(
    draft_id: str, body: DraftPatchIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Правка условий черновика (409 при устаревшей версии). Только владелец черновика."""
    changes = body.model_dump(exclude_none=True, exclude={"expected_revision"})
    return _draft_out(db, scenarios.patch(db, ctx, draft_id, changes, body.expected_revision))


@router.post("/organizations/{org_slug}/scenario-drafts/{draft_id}/publish", status_code=201)
def draft_publish(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Неизменяемая версия условий (422, если проверка не пройдена). Только владелец черновика."""
    version = scenarios.publish(db, ctx, draft_id)
    return {"version_id": version.id, "version": version.version}


@router.get("/organizations/{org_slug}/scenarios")
def scenario_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Опубликованные версии сценариев по доступным станкам. Право scenarios.read."""
    if not ctx.can_any("scenarios.read"):
        raise forbidden("Нет доступа к сценариям.")
    return {"data": scenarios.list_scenarios(db, ctx)}


@router.post("/organizations/{org_slug}/scenarios/{version_id}/runs", status_code=201)
def scenario_run(
    version_id: str, body: ScenarioRunIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Запуск прогона по версии сценария. Права scenarios.read и runs.control_own на станок."""
    run = scenarios.start_run(db, ctx, version_id, body.speed, body.seed, body.start_date)
    return run_queries.run_dict(db, ctx, run)


@router.post("/organizations/{org_slug}/scenario-comparisons")
def scenario_comparison(body: ComparisonIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Расчёт «Что, если убрать замедления?» для полной смены. Права production.read и scenarios.read."""
    shift = shift_queries.get_shift(db, ctx, body.shift_id)
    if not ctx.can("scenarios.read", shift.machine.external_id):
        raise forbidden("Нет доступа к сценариям.")
    return scenarios.comparison(db, ctx, shift, body.target_cycle_s)
