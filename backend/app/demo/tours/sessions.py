"""Владение и прогресс учебных разборов. Рабочая сессия и гостевой токен имеют разные области действия."""

import hmac
import logging
import secrets
from datetime import timedelta

from fastapi import HTTPException, Request
from sqlalchemy.orm import Session

from app.accounts.auth import COOKIE, token_digest
from app.accounts.demo_accounts import is_role_switch_account
from app.accounts.dependencies import current_user, org_context
from app.core.errors import forbidden, not_found
from app.db.base import new_id
from app.db.crud import demo as demo_crud
from app.db.crud.decisions import EventDecisions
from app.db.models.accounts import User
from app.db.models.demo import DemoSession
from app.db.types import utcnow
from app.demo.tours import datasets, forecast_example, workspace
from app.demo.tours.cleanup import purge_expired
from app.demo.tours.schemas import CompleteStep, ForecastExample, StartTour
from app.observability import log_event
from app.shifts.queries import get_shift, shift_input
from app.sources.ingestion import ImportError_ as DatasetImportError

log = logging.getLogger(__name__)
GUEST_COOKIE = "raduga_tour"
TTL = timedelta(hours=24)
MAX_GUEST_SESSIONS = 32


def _user(request: Request, db: Session) -> User | None:
    return current_user(request, db) if COOKIE in request.cookies else None


def _owner(request: Request, user: User | None, org_slug: str | None, guest_secret: str) -> str:
    if user is None:
        return token_digest(f"guest:{guest_secret}")
    # За общей учёткой стенда могут одновременно сидеть разные члены жюри.
    identity = request.cookies[COOKIE] if is_role_switch_account(user) else user.id
    return token_digest(f"member:{org_slug}:{identity}")


def _origin(db: Session, user: User, slug: str):
    ctx = org_context(slug, user, db)
    if not ctx.can_any("demos.use"):
        raise forbidden("Нет права на учебные сессии в этой организации.")
    return ctx


def view(db: Session, tour: DemoSession) -> dict:
    """Текущий шаг и идентификаторы объектов, которые может открыть учебный адаптер."""
    dataset = datasets.BY_VERSION[tour.dataset_version]
    event = workspace.target(db, tour) if isinstance(dataset, datasets.ShiftDataset) else None
    return {
        "id": tour.id,
        "tour": dataset.tour,
        "dataset_version": tour.dataset_version,
        "expires_at": tour.expires_at,
        "source_id": tour.source_id,
        "shift_id": event.shift_id if event else None,
        "event_id": event.id if event else None,
        "completed_steps": tour.completed_steps,
        "current_step": min(tour.completed_steps + 1, len(dataset.steps)),
        "steps": dataset.steps,
        "completed": tour.completed_steps == len(dataset.steps),
        "can_complete_step": tour.completed_steps < len(dataset.steps)
        and (
            dataset != datasets.S01 or tour.completed_steps != 2 or EventDecisions(db, event.id).current_revision() > 0
        ),
    }


def start(db: Session, request: Request, body: StartTour) -> tuple[dict, str | None, bool]:
    """Возобновить копию или атомарно создать новую. Явный повтор перезапуска сохраняет одну новую копию."""
    user = _user(request, db)
    if user is not None and not body.organization:
        raise HTTPException(422, {"code": "organization_required", "message": "Выберите рабочую организацию."})
    if user is None and (body.organization or body.return_shift_id):
        raise not_found("Рабочий контекст недоступен.")
    dataset = datasets.BY_TOUR[body.tour]
    guest = request.cookies.get(GUEST_COOKIE, "")
    owner = _owner(request, user, body.organization, guest)
    # Один владелец может одновременно открыть две вкладки до появления первой строки сессии.
    demo_crud.lock_owner(db, owner)
    if user is not None:
        db.expire_all()
        user = current_user(request, db)
        ctx = _origin(db, user, body.organization)
        if body.return_shift_id:
            get_shift(db, ctx, body.return_shift_id)
    active = demo_crud.active_tour_for_update(db, owner, dataset.version)
    if active and (body.restart_from is None or active.replaces_id == body.restart_from):
        return view(db, active), None, False
    if body.restart_from and (active is None or active.id != body.restart_from):
        raise not_found("Учебная сессия не найдена.")
    if active:
        active.expires_at = utcnow()
    if user is None:
        # Публичная команда импортирует полную учебную смену. Ограничиваем число одновременно живущих
        # гостевых копий независимо от числа браузеров и процессов API.
        demo_crud.lock_guest_capacity(db)
        guest_count = demo_crud.active_guest_count(db)
        if guest_count >= MAX_GUEST_SESSIONS:
            raise HTTPException(429, {"code": "demo_capacity", "message": "Все гостевые учебные места заняты."})
    # Забираем не больше одной просроченной копии за создание новой. При отсутствии трафика
    # тот же сервис запускается эксплуатационной командой и удаляет оставшиеся порции.
    purged = purge_expired(db, limit=1)
    issued = None
    if user is None:
        # Два тура одного браузера используют выданный сервером секрет. Произвольная cookie
        # без действующей копии не становится ключом новой сессии.
        known_guest = active is not None or (guest and demo_crud.active_session_id(db, owner))
        issued = guest if known_guest else secrets.token_urlsafe(32)
        owner = _owner(request, None, None, issued)
    sid = new_id()
    try:
        org_id, source_id, member_id = workspace.provision(
            db, sid, user.display_name if user else "Учебный мастер", dataset
        )
    except (OSError, datasets.DatasetUnavailable, DatasetImportError) as exc:
        log_event(log, logging.ERROR, "tour.fixture_failed", exc=exc, tour=dataset.tour)
        raise HTTPException(
            503, {"code": "demo_dataset_unavailable", "message": "Учебный набор временно недоступен."}
        ) from exc
    if user is not None:
        # Импорт занимает время. Отзыв роли или завершение рабочей сессии до выдачи копии
        # должен откатить всю подготовку.
        db.expire_all()
        _origin(db, current_user(request, db), body.organization)
    tour = demo_crud.create_tour(
        db,
        session_id=sid,
        owner_hash=owner,
        origin_slug=body.organization,
        return_shift_id=body.return_shift_id,
        workspace_id=org_id,
        source_id=source_id,
        membership_id=member_id,
        dataset_version=dataset.version,
        expires_at=utcnow() + TTL,
        replaces_id=body.restart_from,
    )
    result = view(db, tour)
    db.commit()
    for retired_id in purged:
        log_event(log, logging.INFO, "tour.purged", session_id=retired_id)
    log_event(log, logging.INFO, "tour.created", session_id=sid, tour=dataset.tour)
    return result, issued, True


def owned(db: Session, request: Request, sid: str, *, check_origin: bool = True) -> DemoSession:
    """При записи проверяет владельца и TTL после блокировки, в том числе при конкурирующем перезапуске."""
    tour = demo_crud.get_tour(db, sid, for_update=request.method != "GET")
    db.expire_all()
    user = _user(request, db)
    if tour is None or tour.expires_at <= utcnow() or bool(tour.origin_slug) != bool(user):
        raise not_found("Учебная сессия не найдена.")
    owner = _owner(request, user, tour.origin_slug, request.cookies.get(GUEST_COOKIE, ""))
    if not hmac.compare_digest(owner, tour.owner_hash):
        raise not_found("Учебная сессия не найдена.")
    if check_origin and user:
        _origin(db, user, tour.origin_slug)
    return tour


def forecast_material(db: Session, tour: DemoSession, step: int | None = None) -> ForecastExample:
    """Возвращает снимок доступного шага. По ссылке на прошлый шаг факт будущей смены снова скрыт."""
    if tour.dataset_version != datasets.DAYS21.version:
        raise not_found("Учебный прогноз не найден.")
    workspace.local_context(db, tour).require("production.read", datasets.DAYS21.machine)
    current = min(tour.completed_steps + 1, len(datasets.DAYS21.steps))
    if step is None:
        step = current
    if step > current:
        raise HTTPException(409, {"code": "step_out_of_order", "message": "Сначала завершите текущий шаг."})
    try:
        material = ForecastExample.model_validate(forecast_example.example_for_step(step))
        if (
            material.step != step
            or (step >= 2) != bool(material.history)
            or (step >= 3) != (material.forecast is not None)
            or (step == 4) != (material.evaluation is not None)
        ):
            raise datasets.DatasetUnavailable("Учебный пример не соответствует шагу.")
    except (ValueError, datasets.DatasetUnavailable) as exc:
        log_event(log, logging.ERROR, "tour.fixture_failed", exc=exc, tour=datasets.DAYS21.tour)
        raise HTTPException(
            503, {"code": "demo_dataset_unavailable", "message": "Учебный пример временно недоступен."}
        ) from exc
    return material


def complete(db: Session, tour: DemoSession, step: int, body: CompleteStep) -> dict:
    """Завершает шаг по правилам версии тура и подтверждает результат по данным личной копии."""
    dataset = datasets.BY_VERSION[tour.dataset_version]
    if step > len(dataset.steps):
        raise not_found("Шаг отсутствует в выбранном туре.")
    if step <= tour.completed_steps:
        return view(db, tour)
    if step != tour.completed_steps + 1:
        raise HTTPException(409, {"code": "step_out_of_order", "message": "Сначала завершите текущий шаг."})
    if dataset == datasets.DAYS21:
        forecast_material(db, tour, step)
    if dataset == datasets.S01 and step == 3:
        revision = EventDecisions(db, workspace.target(db, tour).id).current_revision()
        if revision == 0 or revision != body.decision_revision:
            raise HTTPException(
                409, {"code": "decision_required", "message": "Сохраните и проверьте текущую версию решения."}
            )
    if dataset == datasets.S10 and step == 2:
        workspace.signal_gap(db, tour)
    if dataset == datasets.S10 and step == 3:
        quality = shift_input(db, workspace.target(db, tour).shift, with_cycles=False).quality
        if quality is None or quality.scope != body.quality_scope:
            raise HTTPException(
                409, {"code": "quality_scope_required", "message": "Укажите, какую часть смены охватывает сводка ОТК."}
            )
    tour.completed_steps = step
    result = view(db, tour)
    db.commit()
    log_event(log, logging.INFO, "tour.step_completed", session_id=tour.id, step=step, tour=dataset.tour)
    return result


def return_context(db: Session, request: Request, tour: DemoSession) -> dict:
    """Выход сохраняет прогресс. Рабочая ссылка повторно проверяется в момент возврата."""
    if tour.origin_slug:
        try:
            ctx = _origin(db, current_user(request, db), tour.origin_slug)
            if tour.return_shift_id:
                get_shift(db, ctx, tour.return_shift_id)
                return {"screen": "shift", "organization": tour.origin_slug, "shift_id": tour.return_shift_id}
        except HTTPException as exc:
            if exc.status_code not in (403, 404):
                raise
            return {"screen": "organizations"}
    return {"screen": "help", "organization": tour.origin_slug}
