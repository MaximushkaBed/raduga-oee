"""Маршруты разбора остановок: очередь и карточка события, анализ ИИ, решение мастера и его наблюдения."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, BackgroundTasks, Depends, Header
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext, org_context
from app.api import API_PREFIX
from app.db.session import get_db
from app.investigations import assessments, decisions, notes
from app.investigations import events as stop_events
from app.shifts import queries as shift_queries
from app.sources import queries as source_queries

router = APIRouter(prefix=API_PREFIX)


# =====================================================================================================
# События остановок и решения мастера
# =====================================================================================================


@router.get("/organizations/{org_slug}/events")
def events(
    source: str,
    shift: str | None = None,
    status: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Очередь остановок с фильтром по смене и статусу. Право production.read; станки вне области скрыты."""
    src = source_queries.get_source(db, ctx, source)
    if shift:
        shift_queries.get_shift(db, ctx, shift)  # смена вне области — 404, а не пустой список
    data = stop_events.list_events(db, ctx, src, shift, status)
    return {"data": data, "total": len(data)}


@router.get("/organizations/{org_slug}/events/{event_id}")
def event(event_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка остановки со свидетельствами и историей. Право evidence.read на станок."""
    stop_event = stop_events.get_event(db, ctx, event_id)
    assessments.interrupt_stale_assessments(
        db
    )  # интерфейс опрашивает событие: зависший анализ не должен крутиться вечно
    return stop_events.event_detail(db, ctx, stop_event)


@router.post("/organizations/{org_slug}/events/{event_id}/assessments", status_code=202)
def assess(
    event_id: str, background: BackgroundTasks, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Запуск анализа причины ИИ (202, результат — опросом события). Право ai.ask на станок."""
    stop_event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    assessment = assessments.start_assessment(db, ctx, stop_event)
    background.add_task(assessments.execute_assessment, assessment.id)
    return {
        "assessment_id": assessment.id,
        "status": assessment.status,
        "links": {"event": f"/api/v1/organizations/{ctx.org.slug}/events/{stop_event.id}"},
    }


class DecisionIn(BaseModel):
    """Решение мастера; expected_version — версия решения, которую видел клиент (0 — решения не было)."""

    category: str
    comment: str | None = Field(default=None, max_length=1000)
    expected_version: int


@router.put("/organizations/{org_slug}/events/{event_id}/decision")
def decide(
    event_id: str,
    body: DecisionIn,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Решение мастера о причине (новая версия; 409 при устаревшей версии). Право decisions.confirm."""
    stop_event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    return decisions.save_decision(
        db, ctx, stop_event, body.category, body.comment, body.expected_version, idempotency_key
    )


# =====================================================================================================
# Наблюдения мастера
# =====================================================================================================


class NoteIn(BaseModel):
    """Новое наблюдение мастера: интервал внутри смены (время со смещением) и текст."""

    shift_id: str
    start: datetime
    end: datetime
    comment: str = Field(max_length=1000)


class NoteRevisionIn(BaseModel):
    """Новая версия своей заметки; не заданные start / end берутся из прежней версии."""

    comment: str = Field(max_length=1000)
    start: datetime | None = None
    end: datetime | None = None
    expected_revision: int


@router.post("/organizations/{org_slug}/notes", status_code=201)
def create_note(body: NoteIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Добавление наблюдения мастера к смене. Право notes.create на станок."""
    shift = shift_queries.get_shift(db, ctx, body.shift_id)
    return notes.create_note(db, ctx, shift, body.start, body.end, body.comment)


@router.post("/organizations/{org_slug}/notes/{note_id}/revisions", status_code=201)
def revise_note(
    note_id: str, body: NoteRevisionIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Новая версия своей заметки (409 при устаревшей версии). Право notes.revise_own, только автор."""
    return notes.revise_note(db, ctx, note_id, body.comment, body.start, body.end, body.expected_revision)
