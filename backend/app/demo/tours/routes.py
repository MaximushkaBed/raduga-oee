"""Закрытый набор действий учебного разбора. Рабочие идентификаторы через него недоступны."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Query, Request, Response
from sqlalchemy.orm import Session

from app.core.config import API_PREFIX, get_settings
from app.core.errors import forbidden, not_found
from app.core.timezone import iso
from app.db.crud.decisions import EventDecisions
from app.db.models.demo import DemoSession
from app.db.session import get_db
from app.demo.tours import datasets, sessions, workspace
from app.demo.tours.schemas import (
    CompleteStep,
    ForecastExample,
    Id,
    ReturnContext,
    SessionView,
    StartTour,
    TourOverview,
)
from app.investigations import decisions, events
from app.investigations.http_errors import decision_http_error
from app.investigations.policy import DecisionError
from app.investigations.review import ShiftReview
from app.investigations.schemas import DecisionIn, DecisionResult, EventDetail
from app.shifts.cycle_modes import fit_cycle_modes
from app.shifts.metrics import compute, slowdown_episodes
from app.shifts.queries import shift_input

router = APIRouter(prefix=f"{API_PREFIX}/demo/sessions", tags=["Учебные разборы"])
DB = Annotated[Session, Depends(get_db)]


def own_session(session_id: Id, request: Request, response: Response, db: DB):
    """Владелец, срок и право на обучение проверяются на каждом действии."""
    response.headers["Cache-Control"] = "private, no-store"
    return sessions.owned(db, request, session_id)


Owned = Annotated[DemoSession, Depends(own_session)]


@router.post(
    "",
    response_model=SessionView,
    status_code=201,
    responses={200: {"model": SessionView, "description": "Возобновлена личная копия"}},
)
def start(body: StartTour, request: Request, response: Response, db: DB):
    """Открыть или возобновить личный тур. Гость получает отдельную HttpOnly cookie, сотруднику нужно demos.use."""
    result, secret, created = sessions.start(db, request, body)
    if secret:
        response.set_cookie(
            sessions.GUEST_COOKIE,
            secret,
            path=router.prefix,
            httponly=True,
            samesite="strict",
            secure=get_settings().cookie_secure,
            max_age=int(sessions.TTL.total_seconds()),
        )
    response.status_code = 201 if created else 200
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/{session_id}", response_model=SessionView)
def read(tour: Owned, db: DB):
    """Восстановить текущий шаг из базы по собственной действующей сессии."""
    return sessions.view(db, tour)


@router.post("/{session_id}/steps/{step}/complete", response_model=SessionView)
def complete(step: Annotated[int, Path(ge=1, le=4)], tour: Owned, db: DB, body: CompleteStep | None = None):
    """Завершить шаг один раз по сохранённому решению S01, области сводки S10 или доступному материалу прогноза."""
    return sessions.complete(db, tour, step, body or CompleteStep())


@router.post("/{session_id}/exit", response_model=ReturnContext)
def leave(session_id: Id, request: Request, db: DB):
    """Вернуть проверенный рабочий контекст с возможностью продолжить обучение до истечения срока."""
    tour = sessions.owned(db, request, session_id, check_origin=False)
    return sessions.return_context(db, request, tour)


@router.get("/{session_id}/forecast-example", response_model=ForecastExample)
def forecast_example(tour: Owned, db: DB, step: Annotated[int | None, Query(ge=1, le=4)] = None):
    """Условия, история и прогноз учебного примера. Факт появляется на четвёртом шаге личной сессии."""
    return sessions.forecast_material(db, tour, step)


@router.get("/{session_id}/workspace/shifts/{shift_id}/analysis", response_model=TourOverview)
def overview(shift_id: str, tour: Owned, db: DB):
    """План, годные, простой и OEE из личной смены, очередь по действующим решениям в ней."""
    event = workspace.target(db, tour)
    if event.shift_id != shift_id:
        raise not_found("Смена не найдена.")
    shift = event.shift
    ctx = workspace.local_context(db, tour)
    ctx.require("production.read", shift.machine.external_id)
    inputs = shift_input(db, shift)
    metrics = compute(inputs)
    gap = None
    if tour.dataset_version == datasets.S10.version:
        ctx.require("sources.raw.read", shift.machine.external_id)
        gap = workspace.signal_gap(db, tour)
    return {
        **metrics,
        "cycle_modes": fit_cycle_modes(inputs),
        "slowdown_episodes": [
            {**ep, "start": iso(ep["start"]), "end": iso(ep["end"])} for ep in slowdown_episodes(inputs)
        ],
        "good": metrics["good"] if metrics["quality_scope"] == "whole_shift" else None,
        "observed_good": metrics["good"] if metrics["quality_scope"] == "observed_cycles_only" else None,
        "signal_gap": {"filename": gap.filename, "row": gap.row_number, "payload": gap.payload} if gap else None,
        "shift_id": shift.id,
        "machine": shift.machine.external_id,
        "target_good": shift.target_good,
        "pending_events": ShiftReview.for_shift(db, shift.id).pending_count,
    }


def _target_event(db: Session, tour: DemoSession, event_id: str):
    event = workspace.target(db, tour)
    if event.id != event_id:
        raise not_found("Событие не найдено.")
    return event


@router.get("/{session_id}/workspace/events/{event_id}", response_model=EventDetail)
def evidence(event_id: str, tour: Owned, db: DB):
    """Свидетельства учебной остановки и сохранённое решение с историей в пространстве обучения."""
    event = _target_event(db, tour, event_id)
    ctx = workspace.local_context(db, tour)
    ctx.require("evidence.read", event.shift.machine.external_id)
    detail = events.event_detail(db, ctx, event)
    # В личном учебном маршруте есть только действие подтверждения причины.
    detail["can_assign_repair"] = False
    detail["permissions"] = {
        "propose": False,
        "raw_read": False,
        "ask_ai": False,
        "decide": tour.dataset_version == datasets.S01.version
        and tour.completed_steps == 2
        and ctx.can("decisions.confirm", event.shift.machine.external_id),
    }
    return detail


@router.put("/{session_id}/workspace/events/{event_id}/decision", response_model=DecisionResult)
def decide(
    event_id: str,
    body: DecisionIn,
    tour: Owned,
    request: Request,
    db: DB,
    idempotency_key: Annotated[
        str | None, Header(alias="Idempotency-Key", min_length=1, max_length=128, pattern=r"^[^\x00]+$")
    ] = None,
):
    """На шаге 3 создать версию решения в личной копии по штатным правилам подтверждения."""
    event = _target_event(db, tour, event_id)
    ctx = workspace.local_context(db, tour)
    if tour.dataset_version != datasets.S01.version:
        raise forbidden("В этом туре доступно только чтение свидетельств.")
    if tour.completed_steps != 2:
        # После перехода к результату потерянный HTTP-ответ можно получить по старому ключу.
        # Блокировка демосессии удерживается до commit решения; новый ключ после шага 3 запрещён.
        replay = (
            idempotency_key is not None
            and EventDecisions(db, event.id).by_request(ctx.user.id, idempotency_key) is not None
        )
        if not replay:
            raise HTTPException(
                409, {"code": "decision_step_required", "message": "Решение сохраняется на третьем шаге."}
            )
    try:
        return decisions.save_decision(
            db,
            ctx,
            event,
            decisions.ConfirmDecision(**body.model_dump(exclude_unset=True)),
            idempotency_key=idempotency_key,
            refresh_context=lambda: workspace.local_context(db, sessions.owned(db, request, tour.id)),
        )
    except DecisionError as exc:
        raise decision_http_error(exc) from exc
