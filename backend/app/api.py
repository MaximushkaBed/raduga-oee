"""HTTP-маршруты API v1 (/api/v1): только транспорт между клиентом и прикладным слоем.

Маршрут разбирает запрос (Pydantic-модели ниже), строит OrgContext заново на каждый запрос, вызывает
функцию services / members / scenarios / ingestion / emulator / streaming и отдаёт её результат.
Каждый маршрут описан одной строкой (назначение и требуемое право) — FastAPI показывает её в /api/docs.

Что модуль намеренно НЕ делает:
- не считает показатели и не дублирует правила предметной области — маршрут вызывает прикладной слой,
  тот вызывает metrics (docs/architecture/adr/0001-modular-monolith.md);
- не решает вопрос доступа скрытием кнопок: каждое право проверяется на сервере для конкретного станка;
  объект чужой организации или вне области — 404, а 403 — только когда объект виден, но действие
  запрещено (docs/architecture/adr/0007-server-side-authorization-with-scopes.md).

Формат ошибки во всех маршрутах: {"code": ..., "message": ..., "details"?: ...}.
"""

from __future__ import annotations

from datetime import datetime

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Request,
    Response,
    UploadFile,
)
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.exc import StaleDataError

from . import emulator, ingestion, members, scenarios, services, streaming
from . import models as m
from .auth import (
    COOKIE,
    OrgContext,
    create_session,
    current_user,
    drop_session,
    org_context,
    role_titles,
    verify_password,
)
from .config import get_settings
from .db import get_db

router = APIRouter(prefix="/api/v1")

SECONDS_PER_DAY = 86400

# Разрешения, которые интерфейс получает в /capabilities, чтобы показать или скрыть разделы и кнопки.
CAPABILITY_PERMISSIONS = (
    "production.read",
    "evidence.read",
    "ai.ask",
    "decisions.confirm",
    "decisions.propose",
    "notes.create",
    "sources.import",
    "sources.raw.read",
    "sources.metadata.read",
    "scenarios.read",
    "scenarios.create",
    "runs.control_own",
    "org.members.read",
    "org.members.invite",
)

# Порядок источников в переключателе: учебный импорт, поток со станка, прогоны; прочие — в конце.
SOURCE_KIND_ORDER = {"import": 0, "stream": 1, "replay": 2}
SOURCE_KIND_OTHER = 9

# Верхняя граница выборки исходных строк за один запрос; фильтры по смене и записи применяются в SQL
# до неё, чтобы граница не отрезала нужные строки (review.md, п. 7).
RAW_RECORDS_LIMIT = 5000


def _set_session_cookie(response: Response, token: str) -> None:
    """Ставит cookie сессии: httpOnly (недоступна скриптам), SameSite=Lax (защита от CSRF для JSON-API)."""
    settings = get_settings()
    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        samesite="lax",
        secure=settings.cookie_secure,
        max_age=settings.session_days * SECONDS_PER_DAY,
    )


def _forbidden(message: str) -> HTTPException:
    """403 forbidden: раздел или действие видны, но прав на них нет."""
    return HTTPException(403, {"code": "forbidden", "message": message})


# =====================================================================================================
# Вход и профиль
# =====================================================================================================


class LoginIn(BaseModel):
    """Логин и пароль личной учётной записи."""

    username: str
    password: str


@router.post("/auth/login")
def login(body: LoginIn, response: Response, db: Session = Depends(get_db)):
    """Вход по логину и паролю; ставит cookie сессии. Доступно без входа; ошибка — 401 invalid_credentials."""
    user = db.scalar(select(m.User).where(m.User.username == body.username.strip().lower()))
    # один ответ для неизвестного логина, неверного пароля и отключённой учётки — не подсказываем, что из них
    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, {"code": "invalid_credentials", "message": "Неверный логин или пароль."})
    token = create_session(db, user)
    _set_session_cookie(response, token)
    return {"ok": True}


@router.post("/auth/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    """Выход: удаляет сессию на сервере и cookie. Доступно без входа (повторный выход безопасен)."""
    drop_session(db, request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/me")
def me(user: m.User = Depends(current_user), db: Session = Depends(get_db)):
    """Текущий пользователь и его активные организации с назначениями ролей. Требуется вход."""
    titles = role_titles()
    orgs = []
    for ms in db.scalars(select(m.Membership).where(m.Membership.user_id == user.id, m.Membership.status == "active")):
        org = db.get(m.Organization, ms.organization_id)
        orgs.append(
            {
                "slug": org.slug,
                "title": org.title,
                "assignments": [
                    {
                        "role": a.role,
                        "role_title": titles.get(a.role, a.role),
                        "scope_type": a.scope_type,
                        "scope_ids": a.scope_ids,
                    }
                    for a in ms.assignments
                ],
            }
        )
    return {"user": {"username": user.username, "display_name": user.display_name}, "organizations": orgs}


@router.get("/organizations/{org_slug}/capabilities")
def capabilities(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Роли, разрешения по станкам и источники — только для отображения интерфейса. Требуется членство."""
    sources = sorted(
        db.scalars(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id)).all(),
        key=lambda s: (SOURCE_KIND_ORDER.get(s.kind, SOURCE_KIND_OTHER), s.slug),
    )
    return {
        "organization": {"slug": ctx.org.slug, "title": ctx.org.title},
        "roles": sorted(ctx.roles),
        "permissions": {
            p: {"any": ctx.can_any(p), "machines": sorted(ctx.machines_with(p))} for p in CAPABILITY_PERMISSIONS
        },
        "sources": [{"slug": s.slug, "title": s.title, "kind": s.kind} for s in sources]
        if ctx.can_any("sources.metadata.read")
        else [],
    }


# =====================================================================================================
# Смены, события остановок, решения мастера
# =====================================================================================================


@router.get("/organizations/{org_slug}/shifts")
def shifts(
    source: str,
    machine: str | None = None,
    until: datetime | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Список смен источника. Право production.read; в список попадают только станки из области."""
    if not ctx.can_any("production.read"):
        raise _forbidden("Нет доступа к производственным данным.")
    src = services.get_source(db, ctx, source)
    return {"data": services.list_shifts(db, ctx, src, machine, until)}


@router.get("/organizations/{org_slug}/shifts/{shift_id}/analysis")
def analysis(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Разбор смены: показатели, основания OEE, эпизоды, остановки. Право production.read на станок."""
    shift = services.get_shift(db, ctx, shift_id)
    return services.shift_analysis(db, ctx, shift)


@router.get("/organizations/{org_slug}/events")
def events(
    source: str,
    shift: str | None = None,
    status: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Очередь остановок с фильтром по смене и статусу. Право production.read; станки вне области скрыты."""
    src = services.get_source(db, ctx, source)
    if shift:
        services.get_shift(db, ctx, shift)  # смена вне области — 404, а не пустой список
    data = services.list_events(db, ctx, src, shift, status)
    return {"data": data, "total": len(data)}


@router.get("/organizations/{org_slug}/events/{event_id}")
def event(event_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка остановки со свидетельствами и историей. Право evidence.read на станок."""
    stop_event = services.get_event(db, ctx, event_id)
    services.interrupt_stale_assessments(db)  # интерфейс опрашивает событие: зависший анализ не должен крутиться вечно
    return services.event_detail(db, ctx, stop_event)


@router.post("/organizations/{org_slug}/events/{event_id}/assessments", status_code=202)
def assess(
    event_id: str, background: BackgroundTasks, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Запуск анализа причины ИИ (202, результат — опросом события). Право ai.ask на станок."""
    stop_event = services.get_event(db, ctx, event_id, permission="production.read")
    assessment = services.start_assessment(db, ctx, stop_event)
    background.add_task(services.execute_assessment, assessment.id)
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
    stop_event = services.get_event(db, ctx, event_id, permission="production.read")
    return services.save_decision(
        db, ctx, stop_event, body.category, body.comment, body.expected_version, idempotency_key
    )


# =====================================================================================================
# Источники, исходные записи, импорт
# =====================================================================================================


@router.get("/organizations/{org_slug}/sources")
def sources(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Источники и пакеты импорта (метаданные, без содержимого строк). Право sources.metadata.read."""
    if not ctx.can_any("sources.metadata.read"):
        raise _forbidden("Нет доступа к источникам.")
    out = []
    for src in db.scalars(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id)):
        batches = db.scalars(
            select(m.ImportBatch).where(m.ImportBatch.source_id == src.id).order_by(m.ImportBatch.created_at.desc())
        ).all()
        out.append(
            {
                "slug": src.slug,
                "title": src.title,
                "kind": src.kind,
                "batches": [
                    {
                        "id": batch.id,
                        "status": batch.status,
                        "created_at": services.iso(batch.created_at),
                        "committed_at": services.iso(batch.committed_at),
                        "files": [file["filename"] for file in batch.report.get("files", [])],
                        "new_records": batch.report.get("new_records"),
                    }
                    for batch in batches
                ],
            }
        )
    return {"data": out}


def _like_escape(value: str) -> str:
    """Экранирует спецсимволы LIKE (\\, %, _), чтобы значение из запроса искалось буквально."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/organizations/{org_slug}/sources/{source}/records")
def raw_records(
    source: str,
    schema: str,
    record_key: str | None = None,
    record_id: str | None = None,
    shift: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Исходные строки источника как пришли («Открыть в источнике»). Право sources.raw.read на станок строки."""
    src = services.get_source(db, ctx, source)
    query = select(m.RawRecord).where(
        m.RawRecord.organization_id == ctx.org.id, m.RawRecord.source_id == src.id, m.RawRecord.schema == schema
    )
    if record_key:
        query = query.where(m.RawRecord.record_key == record_key)
    # Ключ записи — «станок|смена|…»: сужаем выборку в SQL, точная проверка полей payload — ниже.
    if shift:
        query = query.where(
            or_(
                m.RawRecord.record_key.like(f"%|{_like_escape(shift)}|%", escape="\\"),
                m.RawRecord.record_key.like(f"%|{_like_escape(shift)}", escape="\\"),
            )
        )
    if record_id:
        query = query.where(m.RawRecord.record_key.like(f"%|{_like_escape(record_id)}", escape="\\"))
    rows = []
    for rec in db.scalars(query.order_by(m.RawRecord.row_number).limit(RAW_RECORDS_LIMIT)):
        if record_id and rec.payload.get("record_id") != record_id:
            continue
        if shift and rec.payload.get("shift_id") != shift:
            continue
        if not ctx.can("sources.raw.read", rec.payload.get("machine_id")):
            continue
        rows.append(
            {
                "schema": rec.schema,
                "record_key": rec.record_key,
                "filename": rec.filename,
                "row": rec.row_number,
                "payload": rec.payload,
                "batch_id": rec.batch_id,
            }
        )
    # Конкретная запись вне области неотличима от несуществующей — тот же 404.
    if (record_id or record_key) and not rows:
        raise services.not_found("Исходная запись не найдена.")
    return {"data": rows}


def _require_import(ctx: OrgContext):
    """403, если у пользователя нет права импорта ни на один станок."""
    if not ctx.can_any("sources.import"):
        raise _forbidden("Нет права на импорт.")


@router.post("/organizations/{org_slug}/imports/preview")
async def import_preview(
    source: str = Form(...),
    files: list[UploadFile] = File(...),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Предпросмотр импорта CSV: разбор и проверка без записи в аналитику. Право sources.import."""
    _require_import(ctx)
    src = services.get_source(db, ctx, source)
    payload = [(f.filename or "upload.csv", await f.read()) for f in files]
    batch = ingestion.create_preview(db, ctx.org, src, payload, ctx.user.id)
    _check_import_scope(ctx, batch)
    return {"batch_id": batch.id, "checksum": batch.checksum, "report": batch.report}


def _check_import_scope(ctx: OrgContext, batch: m.ImportBatch):
    """Помечает в отчёте предпросмотра смены станков вне области импорта и запрещает принятие пакета.

    Ошибка показывается в отчёте, а не 403: пользователь видит, какие строки мешают, и может убрать файл.
    """
    for shift_info in batch.report.get("shifts", []):
        if not ctx.can("sources.import", shift_info["machine"]):
            batch.report.setdefault("errors", []).append(
                {"filename": None, "row": None, "field": "machine_id", "code": "machine_outside_scope"}
            )
            batch.report["can_commit"] = False


@router.post("/organizations/{org_slug}/imports/{batch_id}/commit")
def import_commit(batch_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Принятие пакета импорта после повторной проверки (409 при ошибках). Право sources.import на все станки."""
    _require_import(ctx)
    batch = db.get(m.ImportBatch, batch_id)
    if batch is None or batch.organization_id != ctx.org.id:
        raise services.not_found("Пакет импорта не найден.")
    for shift_info in batch.report.get("shifts", []):
        ctx.require("sources.import", shift_info["machine"])
    src = db.get(m.DataSource, batch.source_id)
    try:
        report = ingestion.commit_batch(db, ctx.org, src, batch)
    except ingestion.ImportError_ as e:
        raise HTTPException(
            409,
            {"code": "import_rejected", "message": "Пакет не принят: есть ошибки или конфликты.", "details": str(e)},
        ) from None
    return {"batch_id": batch.id, "status": "committed", "report": report}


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
    tpl = services.get_shift(db, ctx, body.template_shift_id)
    ctx.require("runs.control_own", tpl.machine.external_id)
    run = emulator.create_run(db, ctx.org, tpl, body.speed, ctx.user.id)
    return services.run_dict(db, ctx, run)


@router.get("/organizations/{org_slug}/runs")
def list_runs(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Список прогонов эмулятора, новые сверху. Право scenarios.read; прогоны вне области скрыты."""
    if not ctx.can_any("scenarios.read"):
        raise _forbidden("Нет доступа к сценариям.")
    out = []
    for run in db.scalars(
        select(m.SimulationRun)
        .where(m.SimulationRun.organization_id == ctx.org.id)
        .order_by(m.SimulationRun.created_at.desc())
    ):
        if ctx.can("scenarios.read", services.run_machine(db, run)):
            out.append(services.run_dict(db, ctx, run, with_feed=False))
    return {"data": out}


@router.get("/organizations/{org_slug}/runs/{run_id}")
def get_run(run_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Карточка прогона с лентой событий. Право scenarios.read на станок прогона."""
    return services.run_dict(db, ctx, services.get_run(db, ctx, run_id))


@router.post("/organizations/{org_slug}/runs/{run_id}/commands")
def run_command(run_id: str, body: CommandIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Команда прогону (пауза, скорость, следующая смена…). Только владелец прогона с runs.control_own."""
    run = services.get_run(db, ctx, run_id)
    if run.created_by != ctx.user.id or not ctx.can("runs.control_own", services.run_machine(db, run)):
        raise _forbidden("Управлять прогоном может только его владелец.")
    try:
        emulator.command(db, run, body.action, body.speed)
    except StaleDataError:
        # фоновый тик движка изменил прогон одновременно с командой (оптимистическая блокировка)
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Прогон изменился. Повторите команду."}
        ) from None
    return services.run_dict(db, ctx, db.get(m.SimulationRun, run_id))


class StreamIn(BaseModel):
    """Пачка событий потока: {"type": ..., "row": {...}} в формате строк CSV."""

    events: list[dict]


@router.post("/organizations/{org_slug}/streams/{source}/events")
def stream_events(source: str, body: StreamIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Приём потока событий станка (формат строк CSV + state_change/shift_end). Право sources.import на станок."""
    src = services.get_source(db, ctx, source)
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
# Эпизоды замедления, наблюдения мастера, сводка руководителя
# =====================================================================================================


@router.get("/organizations/{org_slug}/shifts/{shift_id}/episodes/{index}")
def episode(shift_id: str, index: int, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Эпизод замедления смены по номеру (с 1). Право evidence.read на станок."""
    shift = services.get_shift(db, ctx, shift_id, permission="evidence.read")
    return services.episode_detail(db, ctx, shift, index)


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
    shift = services.get_shift(db, ctx, body.shift_id)
    return services.create_note(db, ctx, shift, body.start, body.end, body.comment)


@router.post("/organizations/{org_slug}/notes/{note_id}/revisions", status_code=201)
def revise_note(
    note_id: str, body: NoteRevisionIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Новая версия своей заметки (409 при устаревшей версии). Право notes.revise_own, только автор."""
    return services.revise_note(db, ctx, note_id, body.comment, body.start, body.end, body.expected_revision)


@router.get("/organizations/{org_slug}/overview")
def overview(
    source: str = "training-01",
    date: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Сводка руководителя за день по доступным станкам. Право production.read."""
    if not ctx.can_any("production.read"):
        raise _forbidden("Нет доступа к производственным данным.")
    src = services.get_source(db, ctx, source)
    return services.overview_summary(db, ctx, src, date)


# =====================================================================================================
# Участники и доступ (экран 17; правила — в members.py)
# =====================================================================================================


class AssignmentIn(BaseModel):
    """Назначение роли: scope_type — organization / area / machine; scope_ids — slug участков или станки."""

    role: str
    scope_type: str
    scope_ids: list[str] = []


class AssignmentsIn(BaseModel):
    """Полный новый набор назначений участника; expected_revision — версия, которую видел клиент."""

    assignments: list[AssignmentIn]
    expected_revision: int


class InvitationIn(BaseModel):
    """Приглашение с заранее заданными назначениями и необязательной подписью."""

    assignments: list[AssignmentIn]
    label: str | None = Field(default=None, max_length=128)


class AcceptIn(BaseModel):
    """Токен приглашения из ссылки."""

    token: str


class AcceptNewIn(BaseModel):
    """Токен приглашения и данные новой личной учётной записи."""

    token: str
    username: str = Field(max_length=64)
    display_name: str = Field(max_length=128)
    password: str = Field(max_length=256)


@router.get("/organizations/{org_slug}/members")
def members_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Участники, их роли и области, справочник ролей. Право org.members.read."""
    return members.list_members(db, ctx)


@router.put("/organizations/{org_slug}/members/{membership_id}/assignments")
def members_assign(
    membership_id: str, body: AssignmentsIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Замена назначений участника. Базовые роли — org.roles.basic, привилегированные и владелец — только владелец."""
    members.set_assignments(db, ctx, membership_id, [a.model_dump() for a in body.assignments], body.expected_revision)
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/disable")
def members_disable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Блокировка участника (не себя и не последнего владельца). Право org.members.disable."""
    members.set_status(db, ctx, membership_id, "disabled")
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/enable")
def members_enable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Разблокировка участника. Право org.members.disable."""
    members.set_status(db, ctx, membership_id, "active")
    return members.list_members(db, ctx)


@router.get("/organizations/{org_slug}/members/{membership_id}/audit")
def members_audit(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """История изменений доступа участника. Право org.members.read."""
    return {"data": members.member_audit(db, ctx, membership_id)}


@router.get("/organizations/{org_slug}/invitations")
def invitations_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Приглашения организации со статусами. Право org.members.read."""
    return {"data": members.list_invitations(db, ctx)}


@router.post("/organizations/{org_slug}/invitations", status_code=201)
def invitations_create(body: InvitationIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Одноразовое приглашение на 7 дней; токен показывается один раз. Право org.members.invite."""
    inv, token = members.create_invitation(db, ctx, [a.model_dump() for a in body.assignments], body.label)
    # Почтового адаптера нет: ссылку честно отдаём для копирования, токен показывается один раз.
    return {
        "id": inv.id,
        "token": token,
        "path": f"/invite/{token}",
        "expires_at": services.iso(inv.expires_at),
        "delivery": "copy_link",
    }


@router.post("/organizations/{org_slug}/invitations/{invitation_id}/revoke")
def invitations_revoke(invitation_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Отзыв действующего приглашения. Право org.members.invite."""
    members.revoke_invitation(db, ctx, invitation_id)
    return {"ok": True}


@router.get("/invitations/lookup")
def invitation_lookup(token: str, db: Session = Depends(get_db)):
    """Что даёт приглашение (организация, роли). Доступно без входа по действующему токену."""
    return members.lookup_invitation(db, token)


@router.post("/invitations/accept")
def invitation_accept(body: AcceptIn, user: m.User = Depends(current_user), db: Session = Depends(get_db)):
    """Принятие приглашения существующим пользователем. Требуется вход."""
    ms = members.accept_as_user(db, body.token, user)
    return {"organization": db.get(m.Organization, ms.organization_id).slug}


@router.post("/invitations/accept-new")
def invitation_accept_new(body: AcceptNewIn, response: Response, db: Session = Depends(get_db)):
    """Создание учётной записи по приглашению и вход. Доступно без входа, только с действующим токеном."""
    user, token = members.accept_new_account(db, body.token, body.username, body.display_name, body.password)
    _set_session_cookie(response, token)
    return {"username": user.username}


# =====================================================================================================
# Сценарии, прогоны по сценарию, прогнозы (ADR-0010, ADR-0011)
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
        raise _forbidden("Нет доступа к сценариям.")
    return {"data": scenarios.list_scenarios(db, ctx)}


@router.post("/organizations/{org_slug}/scenarios/{version_id}/runs", status_code=201)
def scenario_run(
    version_id: str, body: ScenarioRunIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    """Запуск прогона по версии сценария. Права scenarios.read и runs.control_own на станок."""
    run = scenarios.start_run(db, ctx, version_id, body.speed, body.seed, body.start_date)
    return services.run_dict(db, ctx, run)


@router.get("/organizations/{org_slug}/runs/{run_id}/forecast-view")
def run_forecast_view(run_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Прогноз прогона по сценарию до его виртуальных часов. Право scenarios.read на станок."""
    run = services.get_run(db, ctx, run_id)
    if run.kind != "scenario":
        raise HTTPException(409, {"code": "not_scenario", "message": "Прогноз строится для прогонов по сценарию."})
    return services.forecast_view(db, ctx, run)


@router.get("/organizations/{org_slug}/forecasts")
def forecasts_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Все прогнозы по прогонам сценариев. Право scenarios.read; прогоны вне области скрыты."""
    if not ctx.can_any("scenarios.read"):
        raise _forbidden("Нет доступа к прогнозам.")
    return {"data": services.list_forecasts(db, ctx)}


@router.get("/organizations/{org_slug}/forecasts/{forecast_id}")
def forecast_get(forecast_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Прогноз с его прогоном и экраном прогноза. Право scenarios.read на станок прогона."""
    forecast = services.get_forecast(db, ctx, forecast_id)
    run = db.get(m.SimulationRun, forecast.run_id)
    return {
        "forecast": services.forecast_dict(db, forecast),
        "run": services.run_dict(db, ctx, run, with_feed=False),
        "view": services.forecast_view(db, ctx, run),
    }


@router.post("/organizations/{org_slug}/scenario-comparisons")
def scenario_comparison(body: ComparisonIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Расчёт «Что, если убрать замедления?» для полной смены. Права production.read и scenarios.read."""
    shift = services.get_shift(db, ctx, body.shift_id)
    if not ctx.can("scenarios.read", shift.machine.external_id):
        raise _forbidden("Нет доступа к сценариям.")
    return scenarios.comparison(db, ctx, shift, body.target_cycle_s)
