"""Маршруты разбора остановок: очередь и карточка события, анализ ИИ, решение мастера и его наблюдения."""

from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden, not_found
from app.db.session import get_db
from app.investigations import assessments, decisions, notes, proposals, repairs
from app.investigations import events as stop_events
from app.investigations.http_errors import decision_http_error
from app.investigations.policy import DecisionError
from app.investigations.schemas import (
    AssessmentAccepted,
    DecisionIn,
    DecisionResult,
    EventDetail,
    EventQueue,
    NoteIn,
    NoteResult,
    NoteRevisionIn,
    ProposalIn,
    ProposalOut,
    RepairCommand,
    RepairOrderOut,
    SimilarStop,
)
from app.investigations.similar import ConfirmedStopHistory
from app.shifts import queries as shift_queries
from app.sources import queries as source_queries

router = APIRouter(prefix=API_PREFIX)


# =====================================================================================================
# События остановок и решения мастера
# =====================================================================================================


@router.get("/organizations/{org_slug}/events", response_model=EventQueue)
def events(
    source: str,
    shift: str | None = None,
    status: str | None = None,
    day: Annotated[date | None, Query(alias="date", description="Местная дата начала смены")] = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Очередь видимых остановок. status=repair оставляет остановки с открытым поручением ремонтной службе."""
    if not ctx.can_any("production.read"):
        raise forbidden("Нет доступа к производственным данным.")
    src = source_queries.get_source(db, ctx, source)
    if shift:
        shift_queries.get_shift(db, ctx, shift)  # смена вне области — 404, а не пустой список
    data = stop_events.list_events(db, ctx, src, shift, status, day)
    return {"data": data, "total": len(data)}


@router.get("/organizations/{org_slug}/events/{event_id}", response_model=EventDetail)
def event(event_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка остановки со свидетельствами и историей. Право evidence.read на станок."""
    stop_event = stop_events.get_event(db, ctx, event_id)
    return stop_events.event_detail(db, ctx, stop_event)


@router.get("/organizations/{org_slug}/events/{event_id}/similar", response_model=list[SimilarStop])
def similar(event_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """До трёх подтверждённых случаев на том же станке и в том же источнике. Право evidence.read."""
    event = stop_events.get_event(db, ctx, event_id)
    clock = source_queries.source_clock(db, event.source_id)
    if clock is not None and event.end > clock:
        raise not_found("Событие не найдено.")
    return ConfirmedStopHistory(db, event).read()


@router.post(
    "/organizations/{org_slug}/events/{event_id}/assessments",
    status_code=202,
    response_model=AssessmentAccepted,
    responses={200: {"model": AssessmentAccepted, "description": "Сохранённая оценка при открытии панели"}},
)
def assess(
    org_slug: str,
    event_id: str,
    request: Request,
    response: Response,
    if_missing: bool = False,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Поставить анализ причины в очередь. Новая или выполняемая оценка возвращает 202.

    При if_missing=true завершённая попытка возвращает 200. Результат доступен в карточке события.
    Право ai.ask на станок. Модель вызывает отдельный исполнитель (app.investigations.worker, ADR-0015).
    После ожидания блокировки сервер повторно проверяет сессию, доступ к станку и право запуска.
    Выход из аккаунта даёт 401, станок вне области — 404.
    """
    stop_event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    assessment = assessments.start_assessment(
        db, ctx, stop_event, lambda: refresh_org_context(request, db, org_slug), if_missing=if_missing
    )
    if assessment.status != "running":
        response.status_code = 200
    return {
        "assessment_id": assessment.id,
        "status": assessment.status,
        "links": {"event": f"/api/v1/organizations/{ctx.org.slug}/events/{stop_event.id}"},
    }


@router.post(
    "/organizations/{org_slug}/events/{event_id}/proposals",
    status_code=201,
    response_model=ProposalOut,
    responses={200: {"model": ProposalOut, "description": "Повтор ранее принятого предложения"}},
)
def propose(
    org_slug: str,
    event_id: str,
    body: ProposalIn,
    request: Request,
    response: Response,
    idempotency_key: str | None = Header(
        default=None, alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[^\x00]+$"
    ),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Предложить причину на своём станке. Окончательный вердикт мастер сохраняет отдельным запросом."""
    event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    ctx.require("decisions.propose", event.shift.machine.external_id)
    try:
        result, replayed = proposals.submit_proposal(
            db,
            event,
            lambda: refresh_org_context(request, db, org_slug),
            category=body.category,
            comment=body.comment,
            evidence=[ref.model_dump() for ref in body.evidence],
            key=idempotency_key,
        )
    except DecisionError as exc:
        raise HTTPException(
            {"invalid_evidence": 422, "idempotency_conflict": 409}[exc.code], {"code": exc.code, "message": str(exc)}
        ) from exc
    if replayed:
        response.status_code = 200
    return result


@router.post("/organizations/{org_slug}/events/{event_id}/proposals/{proposal_id}/withdraw", response_model=ProposalOut)
def withdraw_proposal(
    org_slug: str,
    event_id: str,
    proposal_id: str,
    request: Request,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Отзыв автором с правом decisions.propose. Повтор возвращает исходное время отзыва."""
    event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    ctx.require("decisions.propose", event.shift.machine.external_id)
    return proposals.withdraw_proposal(db, event, proposal_id, lambda: refresh_org_context(request, db, org_slug))


@router.put(
    "/organizations/{org_slug}/events/{event_id}/decision",
    response_model=DecisionResult,
    responses={409: {"description": "Изменилась версия решения, изменились свидетельства или занят ключ повтора."}},
)
def decide(
    event_id: str,
    body: DecisionIn,
    request: Request,
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", min_length=1, max_length=128),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Сохранить причину с правом decisions.confirm. Устаревшая версия даёт 409.

    Ответ содержит переход категорий и учтённые секунды принятой ревизии, общий простой и OEE смены.
    """
    stop_event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    try:
        return decisions.save_decision(
            db,
            ctx,
            stop_event,
            decisions.ConfirmDecision(**body.model_dump(exclude_unset=True)),
            idempotency_key=idempotency_key,
            refresh_context=lambda: refresh_org_context(request, db, ctx.org.slug),
        )
    except DecisionError as exc:
        raise decision_http_error(exc) from exc


# =====================================================================================================
# Наблюдения мастера
# =====================================================================================================


@router.post("/organizations/{org_slug}/notes", status_code=201, response_model=NoteResult)
def create_note(body: NoteIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Добавление наблюдения мастера к смене. Право notes.create на станок."""
    shift = shift_queries.get_shift(db, ctx, body.shift_id)
    return notes.create_note(db, ctx, shift, body.start, body.end, body.comment)


@router.post(
    "/organizations/{org_slug}/notes/{note_id}/revisions",
    status_code=201,
    response_model=NoteResult,
    responses={409: {"description": "Версия заметки устарела (version_conflict)."}},
)
def revise_note(
    note_id: str, body: NoteRevisionIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Новая версия своей заметки (409 при устаревшей версии). Право notes.revise_own, только автор."""
    return notes.revise_note(db, ctx, note_id, body.comment, body.start, body.end, body.expected_revision)


@router.put(
    "/organizations/{org_slug}/events/{event_id}/repairs/{revision}",
    response_model=RepairOrderOut,
    responses={
        403: {"description": "Отсутствует право или поручение принято другим исполнителем."},
        404: {"description": "Остановка вне области доступа."},
        409: {"description": "Конфликт версии или повтор ключа с другим содержимым."},
    },
)
def repair(
    org_slug: str,
    event_id: str,
    revision: Annotated[int, Path(gt=0)],
    body: RepairCommand,
    request: Request,
    key: Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[^\x00]+$")],
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Назначить, принять или закрыть ремонт по версии решения. Повтор возвращает текущее состояние поручения."""
    event = stop_events.get_event(db, ctx, event_id, permission="production.read")
    try:
        return repairs.apply_repair(
            db, ctx, event, revision, body, key, lambda: refresh_org_context(request, db, org_slug)
        )
    except DecisionError as exc:
        raise decision_http_error(exc) from exc
