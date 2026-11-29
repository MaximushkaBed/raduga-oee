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


class LoginIn(BaseModel):
    username: str
    password: str


@router.post("/auth/login")
def login(body: LoginIn, response: Response, db: Session = Depends(get_db)):
    user = db.scalar(select(m.User).where(m.User.username == body.username.strip().lower()))
    if user is None or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, {"code": "invalid_credentials", "message": "Неверный логин или пароль."})
    token = create_session(db, user)
    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        samesite="lax",
        secure=get_settings().cookie_secure,
        max_age=get_settings().session_days * 86400,
    )
    return {"ok": True}


@router.post("/auth/logout")
def logout(request: Request, response: Response, db: Session = Depends(get_db)):
    drop_session(db, request.cookies.get(COOKIE))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@router.get("/me")
def me(user: m.User = Depends(current_user), db: Session = Depends(get_db)):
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
    perms = [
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
    ]
    order = {"import": 0, "stream": 1, "replay": 2}
    sources = sorted(
        db.scalars(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id)).all(),
        key=lambda s: (order.get(s.kind, 9), s.slug),
    )
    return {
        "organization": {"slug": ctx.org.slug, "title": ctx.org.title},
        "roles": sorted(ctx.roles),
        "permissions": {p: {"any": ctx.can_any(p), "machines": sorted(ctx.machines_with(p))} for p in perms},
        "sources": [{"slug": s.slug, "title": s.title, "kind": s.kind} for s in sources]
        if ctx.can_any("sources.metadata.read")
        else [],
    }


@router.get("/organizations/{org_slug}/shifts")
def shifts(
    source: str,
    machine: str | None = None,
    until: datetime | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    if not ctx.can_any("production.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к производственным данным."})
    src = services.get_source(db, ctx, source)
    return {"data": services.list_shifts(db, ctx, src, machine, until)}


@router.get("/organizations/{org_slug}/shifts/{shift_id}/analysis")
def analysis(shift_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    sh = services.get_shift(db, ctx, shift_id)
    return services.shift_analysis(db, ctx, sh)


@router.get("/organizations/{org_slug}/events")
def events(
    source: str,
    shift: str | None = None,
    status: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    src = services.get_source(db, ctx, source)
    if shift:
        services.get_shift(db, ctx, shift)
    data = services.list_events(db, ctx, src, shift, status)
    return {"data": data, "total": len(data)}


@router.get("/organizations/{org_slug}/events/{event_id}")
def event(event_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    e = services.get_event(db, ctx, event_id)
    services.interrupt_stale_assessments(db)  # интерфейс опрашивает событие: зависший анализ не должен крутиться вечно
    return services.event_detail(db, ctx, e)


@router.post("/organizations/{org_slug}/events/{event_id}/assessments", status_code=202)
def assess(
    event_id: str, background: BackgroundTasks, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    e = services.get_event(db, ctx, event_id, permission="production.read")
    a = services.start_assessment(db, ctx, e)
    background.add_task(services.execute_assessment, a.id)
    return {
        "assessment_id": a.id,
        "status": a.status,
        "links": {"event": f"/api/v1/organizations/{ctx.org.slug}/events/{e.id}"},
    }


class DecisionIn(BaseModel):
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
    e = services.get_event(db, ctx, event_id, permission="production.read")
    return services.save_decision(db, ctx, e, body.category, body.comment, body.expected_version, idempotency_key)


@router.get("/organizations/{org_slug}/sources")
def sources(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    if not ctx.can_any("sources.metadata.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к источникам."})
    out = []
    for s in db.scalars(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id)):
        batches = db.scalars(
            select(m.ImportBatch).where(m.ImportBatch.source_id == s.id).order_by(m.ImportBatch.created_at.desc())
        ).all()
        out.append(
            {
                "slug": s.slug,
                "title": s.title,
                "kind": s.kind,
                "batches": [
                    {
                        "id": b.id,
                        "status": b.status,
                        "created_at": services.iso(b.created_at),
                        "committed_at": services.iso(b.committed_at),
                        "files": [f["filename"] for f in b.report.get("files", [])],
                        "new_records": b.report.get("new_records"),
                    }
                    for b in batches
                ],
            }
        )
    return {"data": out}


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
    src = services.get_source(db, ctx, source)
    q = select(m.RawRecord).where(
        m.RawRecord.organization_id == ctx.org.id, m.RawRecord.source_id == src.id, m.RawRecord.schema == schema
    )
    esc = lambda v: v.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")  # noqa: E731
    if record_key:
        q = q.where(m.RawRecord.record_key == record_key)
    # ключ записи — «станок|смена|…»: сужаем выборку в SQL, точная проверка полей — ниже
    if shift:
        q = q.where(
            or_(
                m.RawRecord.record_key.like(f"%|{esc(shift)}|%", escape="\\"),
                m.RawRecord.record_key.like(f"%|{esc(shift)}", escape="\\"),
            )
        )
    if record_id:
        q = q.where(m.RawRecord.record_key.like(f"%|{esc(record_id)}", escape="\\"))
    rows = []
    for r in db.scalars(q.order_by(m.RawRecord.row_number).limit(5000)):
        if record_id and r.payload.get("record_id") != record_id:
            continue
        if shift and r.payload.get("shift_id") != shift:
            continue
        if not ctx.can("sources.raw.read", r.payload.get("machine_id")):
            continue
        rows.append(
            {
                "schema": r.schema,
                "record_key": r.record_key,
                "filename": r.filename,
                "row": r.row_number,
                "payload": r.payload,
                "batch_id": r.batch_id,
            }
        )
    if (record_id or record_key) and not rows:
        raise services.not_found("Исходная запись не найдена.")
    return {"data": rows}


def _require_import(ctx: OrgContext):
    if not ctx.can_any("sources.import"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет права на импорт."})


@router.post("/organizations/{org_slug}/imports/preview")
async def import_preview(
    source: str = Form(...),
    files: list[UploadFile] = File(...),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    _require_import(ctx)
    src = services.get_source(db, ctx, source)
    payload = [(f.filename or "upload.csv", await f.read()) for f in files]
    batch = ingestion.create_preview(db, ctx.org, src, payload, ctx.user.id)
    _check_import_scope(ctx, batch)
    return {"batch_id": batch.id, "checksum": batch.checksum, "report": batch.report}


def _check_import_scope(ctx: OrgContext, batch: m.ImportBatch):
    for sh in batch.report.get("shifts", []):
        if not ctx.can("sources.import", sh["machine"]):
            batch.report.setdefault("errors", []).append(
                {"filename": None, "row": None, "field": "machine_id", "code": "machine_outside_scope"}
            )
            batch.report["can_commit"] = False


@router.post("/organizations/{org_slug}/imports/{batch_id}/commit")
def import_commit(batch_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    _require_import(ctx)
    batch = db.get(m.ImportBatch, batch_id)
    if batch is None or batch.organization_id != ctx.org.id:
        raise services.not_found("Пакет импорта не найден.")
    for sh in batch.report.get("shifts", []):
        ctx.require("sources.import", sh["machine"])
    src = db.get(m.DataSource, batch.source_id)
    try:
        report = ingestion.commit_batch(db, ctx.org, src, batch)
    except ingestion.ImportError_ as e:
        raise HTTPException(
            409,
            {"code": "import_rejected", "message": "Пакет не принят: есть ошибки или конфликты.", "details": str(e)},
        ) from None
    return {"batch_id": batch.id, "status": "committed", "report": report}


# ---------------------------------------------------------------- эмулятор ТПА


class RunIn(BaseModel):
    template_shift_id: str
    speed: float = 600


class CommandIn(BaseModel):
    action: str
    speed: float | None = None


@router.post("/organizations/{org_slug}/runs", status_code=201)
def create_run(body: RunIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    tpl = services.get_shift(db, ctx, body.template_shift_id)
    ctx.require("runs.control_own", tpl.machine.external_id)
    run = emulator.create_run(db, ctx.org, tpl, body.speed, ctx.user.id)
    return services.run_dict(db, ctx, run)


@router.get("/organizations/{org_slug}/runs")
def list_runs(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    if not ctx.can_any("scenarios.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к сценариям."})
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
    return services.run_dict(db, ctx, services.get_run(db, ctx, run_id))


@router.post("/organizations/{org_slug}/runs/{run_id}/commands")
def run_command(run_id: str, body: CommandIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    run = services.get_run(db, ctx, run_id)
    if run.created_by != ctx.user.id or not ctx.can("runs.control_own", services.run_machine(db, run)):
        raise HTTPException(403, {"code": "forbidden", "message": "Управлять прогоном может только его владелец."})
    try:
        emulator.command(db, run, body.action, body.speed)
    except StaleDataError:
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Прогон изменился. Повторите команду."}
        ) from None
    return services.run_dict(db, ctx, db.get(m.SimulationRun, run_id))


class StreamIn(BaseModel):
    events: list[dict]


@router.post("/organizations/{org_slug}/streams/{source}/events")
def stream_events(source: str, body: StreamIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Вход для внешнего потока событий станка (формат строк как в CSV + state_change/shift_end)."""
    src = services.get_source(db, ctx, source)
    if src.kind != "stream":
        raise HTTPException(409, {"code": "source_not_stream", "message": "Этот источник не принимает поток событий."})
    for ev in body.events:
        mx = (ev.get("row") or {}).get("machine_id")
        ctx.require("sources.import", mx)
    try:
        stats = streaming.ingest_events(db, ctx.org, src, body.events)
        db.commit()
    except streaming.StreamError as e:
        db.rollback()
        raise HTTPException(
            422, {"code": "event_rejected", "message": "Событие отклонено.", "details": e.as_dict()}
        ) from None
    return stats


# ---------------------------------------------------------------- эпизоды замедления и наблюдения


@router.get("/organizations/{org_slug}/shifts/{shift_id}/episodes/{index}")
def episode(shift_id: str, index: int, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    sh = services.get_shift(db, ctx, shift_id, permission="evidence.read")
    return services.episode_detail(db, ctx, sh, index)


class NoteIn(BaseModel):
    shift_id: str
    start: datetime
    end: datetime
    comment: str = Field(max_length=1000)


class NoteRevisionIn(BaseModel):
    comment: str = Field(max_length=1000)
    start: datetime | None = None
    end: datetime | None = None
    expected_revision: int


@router.post("/organizations/{org_slug}/notes", status_code=201)
def create_note(body: NoteIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    sh = services.get_shift(db, ctx, body.shift_id)
    return services.create_note(db, ctx, sh, body.start, body.end, body.comment)


@router.post("/organizations/{org_slug}/notes/{note_id}/revisions", status_code=201)
def revise_note(
    note_id: str, body: NoteRevisionIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    return services.revise_note(db, ctx, note_id, body.comment, body.start, body.end, body.expected_revision)


@router.get("/organizations/{org_slug}/overview")
def overview(
    source: str = "training-01",
    date: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    if not ctx.can_any("production.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к производственным данным."})
    src = services.get_source(db, ctx, source)
    return services.overview_summary(db, ctx, src, date)


# ---------------------------------------------------------------- участники и доступ (экран 17)


class AssignmentIn(BaseModel):
    role: str
    scope_type: str
    scope_ids: list[str] = []


class AssignmentsIn(BaseModel):
    assignments: list[AssignmentIn]
    expected_revision: int


class InvitationIn(BaseModel):
    assignments: list[AssignmentIn]
    label: str | None = Field(default=None, max_length=128)


class AcceptIn(BaseModel):
    token: str


class AcceptNewIn(BaseModel):
    token: str
    username: str = Field(max_length=64)
    display_name: str = Field(max_length=128)
    password: str = Field(max_length=256)


@router.get("/organizations/{org_slug}/members")
def members_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return members.list_members(db, ctx)


@router.put("/organizations/{org_slug}/members/{membership_id}/assignments")
def members_assign(
    membership_id: str, body: AssignmentsIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    members.set_assignments(db, ctx, membership_id, [a.model_dump() for a in body.assignments], body.expected_revision)
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/disable")
def members_disable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    members.set_status(db, ctx, membership_id, "disabled")
    return members.list_members(db, ctx)


@router.post("/organizations/{org_slug}/members/{membership_id}/enable")
def members_enable(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    members.set_status(db, ctx, membership_id, "active")
    return members.list_members(db, ctx)


@router.get("/organizations/{org_slug}/members/{membership_id}/audit")
def members_audit(membership_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return {"data": members.member_audit(db, ctx, membership_id)}


@router.get("/organizations/{org_slug}/invitations")
def invitations_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return {"data": members.list_invitations(db, ctx)}


@router.post("/organizations/{org_slug}/invitations", status_code=201)
def invitations_create(body: InvitationIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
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
    members.revoke_invitation(db, ctx, invitation_id)
    return {"ok": True}


@router.get("/invitations/lookup")
def invitation_lookup(token: str, db: Session = Depends(get_db)):
    return members.lookup_invitation(db, token)


@router.post("/invitations/accept")
def invitation_accept(body: AcceptIn, user: m.User = Depends(current_user), db: Session = Depends(get_db)):
    ms = members.accept_as_user(db, body.token, user)
    return {"organization": db.get(m.Organization, ms.organization_id).slug}


@router.post("/invitations/accept-new")
def invitation_accept_new(body: AcceptNewIn, response: Response, db: Session = Depends(get_db)):
    user, token = members.accept_new_account(db, body.token, body.username, body.display_name, body.password)
    response.set_cookie(
        COOKIE,
        token,
        httponly=True,
        samesite="lax",
        secure=get_settings().cookie_secure,
        max_age=get_settings().session_days * 86400,
    )
    return {"username": user.username}


# ---------------------------------------------------------------- сценарии, прогоны по сценарию, прогнозы


class DraftIn(BaseModel):
    name: str = Field(max_length=120)
    machine_id: str
    duration_days: int = 21
    schedule: str = "day"
    description: str = Field(default="", max_length=2000)


class DraftPatchIn(BaseModel):
    expected_revision: int
    name: str | None = Field(default=None, max_length=120)
    duration_days: int | None = None
    description: str | None = Field(default=None, max_length=2000)
    schedule: dict | None = None
    baseline: dict | None = None
    effects: dict | None = None


class ScenarioRunIn(BaseModel):
    speed: float = 5000
    seed: int | None = None
    start_date: str | None = None


class ComparisonIn(BaseModel):
    shift_id: str
    target_cycle_s: float | None = None


def _draft_out(db, d):
    return scenarios.draft_dict(db, d)


@router.get("/organizations/{org_slug}/machines/{machine_id}/baseline")
def machine_baseline(machine_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return scenarios.machine_baseline(db, ctx, machine_id)


@router.post("/organizations/{org_slug}/scenario-drafts", status_code=201)
def draft_create(body: DraftIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    d = scenarios.create_draft(db, ctx, body.name, body.machine_id, body.duration_days, body.schedule, body.description)
    return _draft_out(db, d)


@router.get("/organizations/{org_slug}/scenario-drafts/{draft_id}")
def draft_get(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return _draft_out(db, scenarios._draft(db, ctx, draft_id))


@router.post("/organizations/{org_slug}/scenario-drafts/{draft_id}/generate")
def draft_generate(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    return _draft_out(db, scenarios.generate(db, ctx, draft_id))


@router.patch("/organizations/{org_slug}/scenario-drafts/{draft_id}")
def draft_patch(
    draft_id: str, body: DraftPatchIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    changes = body.model_dump(exclude_none=True, exclude={"expected_revision"})
    return _draft_out(db, scenarios.patch(db, ctx, draft_id, changes, body.expected_revision))


@router.post("/organizations/{org_slug}/scenario-drafts/{draft_id}/publish", status_code=201)
def draft_publish(draft_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    v = scenarios.publish(db, ctx, draft_id)
    return {"version_id": v.id, "version": v.version}


@router.get("/organizations/{org_slug}/scenarios")
def scenario_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    if not ctx.can_any("scenarios.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к сценариям."})
    return {"data": scenarios.list_scenarios(db, ctx)}


@router.post("/organizations/{org_slug}/scenarios/{version_id}/runs", status_code=201)
def scenario_run(
    version_id: str, body: ScenarioRunIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)
):
    run = scenarios.start_run(db, ctx, version_id, body.speed, body.seed, body.start_date)
    return services.run_dict(db, ctx, run)


@router.get("/organizations/{org_slug}/runs/{run_id}/forecast-view")
def run_forecast_view(run_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    run = services.get_run(db, ctx, run_id)
    if run.kind != "scenario":
        raise HTTPException(409, {"code": "not_scenario", "message": "Прогноз строится для прогонов по сценарию."})
    return services.forecast_view(db, ctx, run)


@router.get("/organizations/{org_slug}/forecasts")
def forecasts_list(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    if not ctx.can_any("scenarios.read"):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к прогнозам."})
    return {"data": services.list_forecasts(db, ctx)}


@router.get("/organizations/{org_slug}/forecasts/{forecast_id}")
def forecast_get(forecast_id: str, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    f = services.get_forecast(db, ctx, forecast_id)
    run = db.get(m.SimulationRun, f.run_id)
    return {
        "forecast": services.forecast_dict(db, f),
        "run": services.run_dict(db, ctx, run, with_feed=False),
        "view": services.forecast_view(db, ctx, run),
    }


@router.post("/organizations/{org_slug}/scenario-comparisons")
def scenario_comparison(body: ComparisonIn, ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    sh = services.get_shift(db, ctx, body.shift_id)
    if not ctx.can("scenarios.read", sh.machine.external_id):
        raise HTTPException(403, {"code": "forbidden", "message": "Нет доступа к сценариям."})
    return scenarios.comparison(db, ctx, sh, body.target_cycle_s)
