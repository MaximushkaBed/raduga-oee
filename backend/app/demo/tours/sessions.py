"""Владение и прогресс учебных разборов. Рабочая сессия и гостевой токен имеют разные области действия."""

import hmac
import logging
import secrets
from datetime import timedelta

from fastapi import HTTPException, Request
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.accounts.auth import COOKIE, token_digest
from app.accounts.demo_accounts import is_role_switch_account
from app.accounts.dependencies import current_user, org_context
from app.core.errors import forbidden, not_found
from app.db.base import new_id
from app.db.models.accounts import User
from app.db.models.demo import DemoSession
from app.db.types import utcnow
from app.demo.tours import datasets, workspace
from app.demo.tours.cleanup import purge_expired
from app.demo.tours.schemas import CompleteStep, StartTour
from app.investigations.decision_queries import current_decision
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
    event = workspace.target(db, tour)
    dataset = datasets.BY_VERSION[tour.dataset_version]
    return {
        "id": tour.id,
        "tour": dataset.tour,
        "dataset_version": tour.dataset_version,
        "expires_at": tour.expires_at,
        "source_id": tour.source_id,
        "shift_id": event.shift_id,
        "event_id": event.id,
        "completed_steps": tour.completed_steps,
        "current_step": min(tour.completed_steps + 1, len(dataset.steps)),
        "steps": dataset.steps,
        "completed": tour.completed_steps == len(dataset.steps),
        "can_complete_step": tour.completed_steps < len(dataset.steps)
        and (dataset != datasets.S01 or tour.completed_steps != 2 or current_decision(db, event) is not None),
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
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:owner, 0))"), {"owner": owner})
    if user is not None:
        db.expire_all()
        user = current_user(request, db)
        ctx = _origin(db, user, body.organization)
        if body.return_shift_id:
            get_shift(db, ctx, body.return_shift_id)
    active = db.scalar(
        select(DemoSession)
        .where(
            DemoSession.owner_hash == owner,
            DemoSession.dataset_version == dataset.version,
            DemoSession.expires_at > utcnow(),
        )
        .with_for_update()
    )
    if active and (body.restart_from is None or active.replaces_id == body.restart_from):
        return view(db, active), None, False
    if body.restart_from and (active is None or active.id != body.restart_from):
        raise not_found("Учебная сессия не найдена.")
    if active:
        active.expires_at = utcnow()
    if user is None:
        # Публичная команда импортирует полную учебную смену. Ограничиваем число одновременно живущих
        # гостевых копий независимо от числа браузеров и процессов API.
        db.execute(text("SELECT pg_advisory_xact_lock(514702, 1)"))
        guest_count = db.scalar(
            select(func.count())
            .select_from(DemoSession)
            .where(DemoSession.origin_slug.is_(None), DemoSession.expires_at > utcnow())
        )
        if guest_count >= MAX_GUEST_SESSIONS:
            raise HTTPException(429, {"code": "demo_capacity", "message": "Все гостевые учебные места заняты."})
    # Забираем не больше одной просроченной копии за создание новой. При отсутствии трафика
    # тот же сервис запускается эксплуатационной командой и удаляет оставшиеся порции.
    purged = purge_expired(db, limit=1)
    issued = None
    if user is None:
        # Два тура одного браузера используют выданный сервером секрет. Произвольная cookie
        # без действующей копии не становится ключом новой сессии.
        known_guest = active is not None or (
            guest
            and db.scalar(
                select(DemoSession.id)
                .where(DemoSession.owner_hash == owner, DemoSession.expires_at > utcnow())
                .limit(1)
            )
        )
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
    tour = DemoSession(
        id=sid,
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
    if user is not None:
        # Импорт занимает время. Отзыв роли или завершение рабочей сессии до выдачи копии
        # должен откатить всю подготовку.
        db.expire_all()
        _origin(db, current_user(request, db), body.organization)
    db.add(tour)
    # Проверяем наличие целевой остановки до публикации всей копии.
    result = view(db, tour)
    db.commit()
    for retired_id in purged:
        log_event(log, logging.INFO, "tour.purged", session_id=retired_id)
    log_event(log, logging.INFO, "tour.created", session_id=sid, tour=dataset.tour)
    return result, issued, True


def owned(db: Session, request: Request, sid: str, *, check_origin: bool = True) -> DemoSession:
    """При записи проверяет владельца и TTL после блокировки, в том числе при конкурирующем перезапуске."""
    stmt = select(DemoSession).where(DemoSession.id == sid)
    if request.method != "GET":
        stmt = stmt.with_for_update()
    tour = db.scalar(stmt.execution_options(populate_existing=True))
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


def complete(db: Session, tour: DemoSession, step: int, body: CompleteStep) -> dict:
    """Завершает шаг по правилам версии тура и подтверждает результат по данным личной копии."""
    dataset = datasets.BY_VERSION[tour.dataset_version]
    if step > len(dataset.steps):
        raise not_found("Шаг отсутствует в выбранном туре.")
    if step <= tour.completed_steps:
        return view(db, tour)
    if step != tour.completed_steps + 1:
        raise HTTPException(409, {"code": "step_out_of_order", "message": "Сначала завершите текущий шаг."})
    if dataset == datasets.S01 and step == 3:
        decision = current_decision(db, workspace.target(db, tour))
        if decision is None or decision.revision != body.decision_revision:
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
