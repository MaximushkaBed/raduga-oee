"""Прикладной слой: сборка смены, анализ, очередь остановок, свидетельства, оценка ИИ и решение мастера.

API (и в будущем помощник/MCP) вызывают только эти функции, расчёты не дублируются.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import ai, metrics
from . import models as m
from .auth import OrgContext
from .config import get_settings
from .db import session_factory, utcnow

CATEGORY_TITLES = {
    "failure": "Поломка",
    "changeover": "Переналадка",
    "material_wait": "Ожидание сырья",
    "other": "Иное",
}


@lru_cache
def _tz() -> ZoneInfo:
    return ZoneInfo(get_settings().display_tz)


def iso(dt: datetime | None) -> str | None:
    return dt.astimezone(_tz()).isoformat() if dt else None


def not_found(what: str = "Объект не найден."):
    return HTTPException(404, {"code": "not_found", "message": what})


# ---------------------------------------------------------------- источники и смены


def get_source(db: Session, ctx: OrgContext, slug: str) -> m.DataSource:
    src = db.scalar(select(m.DataSource).where(m.DataSource.organization_id == ctx.org.id, m.DataSource.slug == slug))
    if src is None:
        raise not_found("Источник не найден.")
    return src


def get_shift(db: Session, ctx: OrgContext, shift_id: str, permission: str = "production.read") -> m.Shift:
    sh = db.get(m.Shift, shift_id)
    # Чужая организация и станок вне области дают одинаковый 404: не раскрываем существование.
    if sh is None or sh.organization_id != ctx.org.id or not ctx.can(permission, sh.machine.external_id):
        raise not_found("Смена не найдена.")
    return sh


def latest_quality(db: Session, shift: m.Shift) -> m.QualitySummary | None:
    return db.scalar(
        select(m.QualitySummary)
        .where(m.QualitySummary.shift_id == shift.id)
        .order_by(m.QualitySummary.revision.desc())
        .limit(1)
    )


def source_clock(db: Session, source_id: str) -> datetime | None:
    """Граница доступной истории источника: виртуальные часы прогона эмулятора; для импорта — нет границы."""
    run = db.scalar(select(m.SimulationRun).where(m.SimulationRun.source_id == source_id))
    return run.virtual_now if run else None


def state_rows(states, horizon: datetime) -> list[dict]:
    """Продолжающееся состояние отображается до границы известного и помечается open."""
    return [
        {
            "record_id": s.record_id,
            "start": iso(s.start),
            "end": iso(s.end or max(horizon, s.start)),
            "state": s.state,
            "open": s.end is None,
        }
        for s in states
    ]


def shift_input(db: Session, shift: m.Shift, with_cycles: bool = True) -> metrics.ShiftIn:
    states = db.scalars(
        select(m.StateObservation).where(m.StateObservation.shift_id == shift.id).order_by(m.StateObservation.start)
    ).all()
    breaks = db.scalars(select(m.PlannedBreak).where(m.PlannedBreak.shift_id == shift.id)).all()
    q = latest_quality(db, shift)
    cycles = []
    if with_cycles:
        cycles = [
            metrics.CycleIn(c.cycle_no, c.end, c.duration_s, c.produced)
            for c in db.scalars(select(m.Cycle).where(m.Cycle.shift_id == shift.id).order_by(m.Cycle.cycle_no))
        ]
    return metrics.ShiftIn(
        start=shift.start,
        end=shift.end,
        planned_seconds=shift.planned_seconds,
        ideal_cycle_s=shift.ideal_cycle_s,
        active_cavities=shift.active_cavities,
        target_good=shift.target_good,
        states=[metrics.StateIn(s.record_id, s.start, s.end, s.state) for s in states],
        breaks=[metrics.Interval(b.start, b.end) for b in breaks],
        quality=metrics.QualityIn(q.scope, q.produced, q.rejected) if q else None,
        cycles=cycles,
        as_of=source_clock(db, shift.source_id),
    )


def shift_summary(db: Session, shift: m.Shift, source: m.DataSource) -> dict:
    calc = metrics.compute(shift_input(db, shift))
    return {
        "id": shift.id,
        "external_id": shift.external_id,
        "machine": shift.machine.external_id,
        "product": shift.product,
        "source": source.slug,
        "start": iso(shift.start),
        "end": iso(shift.end),
        "date": shift.start.astimezone(_tz()).date().isoformat(),
        "complete": calc["complete"],
        "open": calc["open"],
        "incomplete_reasons": calc["incomplete_reasons"],
        "good": calc["good"],
        "target_good": shift.target_good,
        "fulfillment": calc["fulfillment"],
        "oee": calc["oee"],
        "no_signal_seconds": calc["no_signal_seconds"],
        "pending_events": pending_count(db, shift),
    }


def list_shifts(
    db: Session, ctx: OrgContext, source: m.DataSource, machine: str | None = None, until: datetime | None = None
) -> list[dict]:
    allowed = ctx.machines_with("production.read")
    q = (
        select(m.Shift)
        .where(m.Shift.organization_id == ctx.org.id, m.Shift.source_id == source.id)
        .order_by(m.Shift.start, m.Shift.external_id)
    )
    if until is not None:
        q = q.where(m.Shift.end <= until)
    out = []
    for sh in db.scalars(q):
        mx = sh.machine.external_id
        if mx not in allowed or (machine and mx != machine):
            continue
        out.append(shift_summary(db, sh, source))
    return out


def shift_analysis(db: Session, ctx: OrgContext, shift: m.Shift) -> dict:
    inp = shift_input(db, shift)
    calc = metrics.compute(inp)
    episodes = metrics.slowdown_episodes(inp)
    source = db.get(m.DataSource, shift.source_id)
    events = [event_row(db, e) for e in shift_events(db, shift)]
    cats = metrics.category_minutes(
        [
            ((e["end_dt"] - e["start_dt"]).total_seconds(), e["decision"]["category"] if e["decision"] else None)
            for e in events
        ]
    )
    for e in events:
        e.pop("start_dt"), e.pop("end_dt")
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "machine": shift.machine.external_id,
            "shift": shift.external_id,
            "shift_id": shift.id,
            "product": shift.product,
            "date": shift.start.astimezone(_tz()).date().isoformat(),
            "start": iso(shift.start),
            "end": iso(shift.end),
            "timezone": get_settings().display_tz,
        },
        "as_of": iso(utcnow()),
        "status": "open" if inp.is_open else "completed",
        "metrics": {**calc, "live": _live_iso(calc["live"])},
        "basis": basis(calc),
        "episodes": [
            {
                **ep,
                "start": iso(ep["start"]),
                "end": iso(ep["end"]),
                "evidence_ids": interval_evidence_ids(db, shift, ep["start"], ep["end"]),
            }
            for ep in episodes
        ],
        "states": state_rows(inp.states, inp.horizon),
        "breaks": [{"start": iso(b.start), "end": iso(b.end)} for b in inp.breaks],
        "cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced}
            for c in inp.cycles
        ],
        "events": events,
        "downtime_by_category_seconds": cats,
        "permissions": {
            "decide": ctx.can("decisions.confirm", shift.machine.external_id),
            "ask_ai": ctx.can("ai.ask", shift.machine.external_id),
            "raw_read": ctx.can("sources.raw.read", shift.machine.external_id),
        },
    }


def interval_evidence_ids(db: Session, shift: m.Shift, start: datetime, end: datetime) -> list[str]:
    return [r["record_id"] for r in interval_evidence(db, shift.id, start, end)]


def _live_iso(live: dict | None) -> dict | None:
    if live is None:
        return None
    return {**live, "as_of": iso(live["as_of"]), "current_state_since": iso(live["current_state_since"])}


def basis(c: dict) -> dict | None:
    """Основания коэффициентов с исходными величинами и единицами — для раскрытия формулы OEE."""
    if not c["complete"]:
        return None
    t = c["ideal_seconds_per_unit"]
    return {
        "availability": {
            "formula": "A = Tработы / Tплан",
            "numerator_seconds": c["run_seconds"],
            "denominator_seconds": c["planned_seconds"],
        },
        "performance": {
            "formula": "P = Произведено × tизд / Tработы",
            "produced_units": c["produced"],
            "ideal_seconds_per_unit": t,
            "run_seconds": c["run_seconds"],
        },
        "quality": {"formula": "Q = Годные / Произведено", "good_units": c["good"], "produced_units": c["produced"]},
        "oee": {
            "formula": "OEE = A × P × Q = Годные × tизд / Tплан",
            "good_units": c["good"],
            "ideal_seconds_per_unit": t,
            "planned_seconds": c["planned_seconds"],
        },
    }


# ---------------------------------------------------------------- события


def shift_events(db: Session, shift: m.Shift) -> list[m.StopEvent]:
    return list(db.scalars(select(m.StopEvent).where(m.StopEvent.shift_id == shift.id).order_by(m.StopEvent.start)))


def current_decision(db: Session, event: m.StopEvent) -> m.MasterDecision | None:
    return db.scalar(
        select(m.MasterDecision)
        .where(m.MasterDecision.event_id == event.id)
        .order_by(m.MasterDecision.revision.desc())
        .limit(1)
    )


def latest_assessment(db: Session, event: m.StopEvent) -> m.CauseAssessment | None:
    return db.scalar(
        select(m.CauseAssessment)
        .where(m.CauseAssessment.event_id == event.id)
        .order_by(m.CauseAssessment.created_at.desc())
        .limit(1)
    )


def evidence_hash(db: Session, event: m.StopEvent) -> str:
    import hashlib

    recs = [(r["record_id"], r.get("revision", 0), r["text"]) for r in evidence_for(db, event)]
    return hashlib.sha256(repr(sorted(recs)).encode()).hexdigest()


def review_status(
    decision: m.MasterDecision | None, assessment: m.CauseAssessment | None, current_evidence: str | None = None
) -> str:
    if decision is not None:
        # новое свидетельство после решения не переписывает вердикт, но возвращает событие на пересмотр
        if decision.evidence_hash and current_evidence and decision.evidence_hash != current_evidence:
            return "needs_review"
        return "confirmed"
    if assessment is not None and assessment.status == "needs_clarification":
        return "needs_clarification"
    return "pending"


def needs_attention(db: Session, e: m.StopEvent) -> bool:
    """Событие ждёт мастера: решения нет или после решения появились новые свидетельства."""
    d = current_decision(db, e)
    return d is None or (d.evidence_hash is not None and d.evidence_hash != evidence_hash(db, e))


def pending_count(db: Session, shift: m.Shift) -> int:
    return sum(1 for e in shift_events(db, shift) if needs_attention(db, e))


def interval_evidence(
    db: Session, shift_id: str, start: datetime, end: datetime, viewer_id: str | None = None
) -> list[dict]:
    """Сообщения станка с time ∈ [start,end) и записи мастера (последняя версия) с пересечением интервала.

    Более поздние или ранние записи не подставляются: интервал определяет, что относится к делу.
    """
    msgs = db.scalars(
        select(m.ControllerMessage)
        .where(
            m.ControllerMessage.shift_id == shift_id, m.ControllerMessage.time >= start, m.ControllerMessage.time < end
        )
        .order_by(m.ControllerMessage.time)
    ).all()
    latest_rev = (
        select(m.MasterNote.record_id, func.max(m.MasterNote.revision).label("rev"))
        .where(m.MasterNote.shift_id == shift_id)
        .group_by(m.MasterNote.record_id)
        .subquery()
    )
    notes = db.scalars(
        select(m.MasterNote)
        .join(
            latest_rev, (m.MasterNote.record_id == latest_rev.c.record_id) & (m.MasterNote.revision == latest_rev.c.rev)
        )
        .where(m.MasterNote.shift_id == shift_id, m.MasterNote.start < end, m.MasterNote.end > start)
        .order_by(m.MasterNote.start)
    ).all()
    out = [
        {
            "record_id": x.record_id,
            "kind": "controller_message",
            "schema": "messages",
            "origin": "import",
            "time": iso(x.time),
            "text": x.message,
        }
        for x in msgs
    ]
    for n in notes:
        author = db.get(m.User, n.author_user_id) if n.author_user_id else None
        out.append(
            {
                "record_id": n.record_id,
                "kind": "master_note",
                "schema": "notes",
                "origin": n.origin,
                "note_id": n.id,
                "start": iso(n.start),
                "end": iso(n.end),
                "text": n.comment,
                "revision": n.revision,
                "author": author.display_name if author else None,
                "created_at": iso(n.created_at) if n.origin == "user" else None,
                "editable": bool(viewer_id and n.author_user_id == viewer_id),
            }
        )
    return out


def evidence_for(db: Session, event: m.StopEvent, viewer_id: str | None = None) -> list[dict]:
    return interval_evidence(db, event.shift_id, event.start, event.end, viewer_id)


def assessment_input(db: Session, event: m.StopEvent) -> ai.AssessmentInput:
    sh = event.shift
    stop = {
        "event_record_id": event.state_record_id,
        "machine": sh.machine.external_id,
        "shift": sh.external_id,
        "product": sh.product,
        "start": iso(event.start),
        "end": iso(event.end),
        "duration_minutes": (event.end - event.start).total_seconds() / 60,
    }
    records = [
        {k: v for k, v in r.items() if k in ("record_id", "kind", "time", "start", "end", "text")}
        for r in evidence_for(db, event)
    ]
    return ai.AssessmentInput(stop=stop, records=records)


def assessment_dict(db: Session, a: m.CauseAssessment | None, event: m.StopEvent) -> dict | None:
    if a is None:
        return None
    return {
        "id": a.id,
        "status": a.status,
        "category": a.category,
        "category_title": CATEGORY_TITLES.get(a.category) if a.category else None,
        "explanation": a.explanation,
        "evidence_ids": a.evidence_ids,
        "conflict": a.conflict,
        "provider": a.provider,
        "model": a.model,
        "served_model": a.served_model,
        "prompt_version": a.prompt_version,
        "error": {"code": a.error_code, "message": a.error_message} if a.status == "error" else None,
        "created_at": iso(a.created_at),
        "finished_at": iso(a.finished_at),
        # Устаревшая оценка: свидетельства изменились после анализа.
        "stale": a.status not in ("running", "error") and a.input_hash != assessment_input(db, event).input_hash(),
    }


def decision_dict(d: m.MasterDecision | None) -> dict | None:
    if d is None:
        return None
    return {
        "id": d.id,
        "revision": d.revision,
        "category": d.category,
        "category_title": CATEGORY_TITLES[d.category],
        "comment": d.comment,
        "author": d.author.display_name,
        "created_at": iso(d.created_at),
        "based_on_assessment_id": d.based_on_assessment_id,
    }


def event_row(db: Session, e: m.StopEvent) -> dict:
    d = current_decision(db, e)
    a = latest_assessment(db, e)
    return {
        "id": e.id,
        "record_id": e.state_record_id,
        "shift_id": e.shift_id,
        "shift": e.shift.external_id,
        "machine": e.shift.machine.external_id,
        "start": iso(e.start),
        "end": iso(e.end),
        "start_dt": e.start,
        "end_dt": e.end,
        "duration_seconds": (e.end - e.start).total_seconds(),
        "review_status": review_status(d, a, evidence_hash(db, e) if d is not None else None),
        "assessment": assessment_dict(db, a, e),
        "decision": decision_dict(d),
    }


def get_event(db: Session, ctx: OrgContext, event_id: str, permission: str = "evidence.read") -> m.StopEvent:
    e = db.get(m.StopEvent, event_id)
    if e is None or e.organization_id != ctx.org.id or not ctx.can(permission, e.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    return e


def list_events(
    db: Session, ctx: OrgContext, source: m.DataSource, shift_id: str | None, status: str | None
) -> list[dict]:
    allowed = ctx.machines_with("production.read")
    q = select(m.StopEvent).where(m.StopEvent.organization_id == ctx.org.id, m.StopEvent.source_id == source.id)
    if shift_id:
        q = q.where(m.StopEvent.shift_id == shift_id)
    out = []
    for e in db.scalars(q.order_by(m.StopEvent.start)):
        if e.shift.machine.external_id not in allowed:
            continue
        row = event_row(db, e)
        row.pop("start_dt"), row.pop("end_dt")
        if (
            status
            and status != "all"
            and row["review_status"] != status
            and not (status == "pending" and row["review_status"] == "needs_review")
        ):
            continue
        out.append(row)
    return out


def event_detail(db: Session, ctx: OrgContext, e: m.StopEvent) -> dict:
    row = event_row(db, e)
    row.pop("start_dt"), row.pop("end_dt")
    mx = e.shift.machine.external_id
    history = db.scalars(
        select(m.MasterDecision).where(m.MasterDecision.event_id == e.id).order_by(m.MasterDecision.revision)
    ).all()
    assessments = db.scalars(
        select(m.CauseAssessment).where(m.CauseAssessment.event_id == e.id).order_by(m.CauseAssessment.created_at)
    ).all()
    states = db.scalars(
        select(m.StateObservation).where(m.StateObservation.shift_id == e.shift_id).order_by(m.StateObservation.start)
    ).all()
    return {
        **row,
        "source": db.get(m.DataSource, e.source_id).slug,
        "product": e.shift.product,
        "evidence": evidence_for(db, e, ctx.user.id),
        "states": state_rows(states, source_clock(db, e.source_id) or e.shift.end),
        "decision_history": [decision_dict(d) for d in history],
        "assessment_history": [assessment_dict(db, a, e) for a in assessments],
        "version": history[-1].revision if history else 0,
        "permissions": {
            "decide": ctx.can("decisions.confirm", mx),
            "ask_ai": ctx.can("ai.ask", mx),
            "raw_read": ctx.can("sources.raw.read", mx),
        },
    }


# ---------------------------------------------------------------- оценка ИИ


ASSESSMENT_LEASE = timedelta(minutes=5)


def interrupt_stale_assessments(db: Session, older_than: timedelta | None = ASSESSMENT_LEASE) -> int:
    """Анализ в фоне процесса теряется при перезапуске: такие записи честно помечаются ошибкой, а не висят в running."""
    q = select(m.CauseAssessment).where(m.CauseAssessment.status == "running")
    if older_than is not None:
        q = q.where(m.CauseAssessment.created_at < utcnow() - older_than)
    n = 0
    for a in db.scalars(q):
        a.status = "error"
        a.error_code = "interrupted"
        a.error_message = "Анализ прерван (перезапуск сервера или превышено время ожидания). Запустите повторно."
        a.finished_at = utcnow()
        n += 1
    if n:
        db.commit()
    return n


def start_assessment(db: Session, ctx: OrgContext, e: m.StopEvent) -> m.CauseAssessment:
    ctx.require("ai.ask", e.shift.machine.external_id)
    interrupt_stale_assessments(db)
    running = db.scalar(
        select(m.CauseAssessment).where(m.CauseAssessment.event_id == e.id, m.CauseAssessment.status == "running")
    )
    if running is not None:
        return running
    inp = assessment_input(db, e)
    provider, model = ai.provider_info()
    a = m.CauseAssessment(
        event_id=e.id,
        status="running",
        provider=provider,
        model=model,
        prompt_version=ai.PROMPT_VERSION,
        input_hash=inp.input_hash(),
        input_record_ids=[r["record_id"] for r in inp.records],
        created_by=ctx.user.id,
    )
    db.add(a)
    db.commit()
    return a


def execute_assessment(assessment_id: str) -> None:
    """Выполняется в фоне отдельной сессией БД; результат или ошибка сохраняются в ту же запись."""
    db = session_factory()()
    try:
        a = db.get(m.CauseAssessment, assessment_id)
        if a is None or a.status != "running":
            return
        e = db.get(m.StopEvent, a.event_id)
        inp = assessment_input(db, e)
        if inp.input_hash() != a.input_hash:
            # свидетельства изменились между запросом и выполнением: фиксируем то, что реально ушло в модель
            a.input_hash = inp.input_hash()
            a.input_record_ids = [r["record_id"] for r in inp.records]
        try:
            res = ai.run_assessment(inp)
            a.status = res.status
            a.category = res.category
            a.explanation = res.explanation
            a.evidence_ids = res.evidence_ids
            a.conflict = res.conflict
            a.raw_output = res.raw_output
            a.served_model = res.served_model
            a.request_id = res.request_id
        except ai.AssessmentError as err:
            a.status = "error"
            a.error_code = err.code
            a.error_message = err.message
            a.raw_output = err.raw_output
            a.request_id = err.request_id
        except Exception as err:  # noqa: BLE001 - любая иная ошибка фиксируется как ошибка анализа
            a.status = "error"
            a.error_code = "internal_error"
            a.error_message = f"Внутренняя ошибка анализа: {type(err).__name__}"
        a.finished_at = utcnow()
        db.commit()
    finally:
        db.close()


# ---------------------------------------------------------------- решение мастера


def save_decision(
    db: Session,
    ctx: OrgContext,
    e: m.StopEvent,
    category: str,
    comment: str | None,
    expected_version: int,
    idempotency_key: str | None,
) -> dict:
    ctx.require("decisions.confirm", e.shift.machine.external_id)
    if category not in CATEGORY_TITLES:
        raise HTTPException(422, {"code": "invalid_category", "message": "Неизвестная категория причины."})
    if idempotency_key:
        prev = db.scalar(
            select(m.MasterDecision).where(
                m.MasterDecision.event_id == e.id,
                m.MasterDecision.author_user_id == ctx.user.id,
                m.MasterDecision.idempotency_key == idempotency_key,
            )
        )
        if prev is not None:
            return decision_response(db, ctx, e, replayed=True)
    current = current_decision(db, e)
    version = current.revision if current else 0
    if expected_version != version:
        raise HTTPException(
            409,
            {
                "code": "version_conflict",
                "message": "Запись изменилась. Обновите данные.",
                "details": {"current_version": version},
            },
        )
    a = latest_assessment(db, e)
    db.add(
        m.MasterDecision(
            event_id=e.id,
            revision=version + 1,
            category=category,
            comment=(comment or "").strip() or None,
            based_on_assessment_id=a.id if a and a.status not in ("running", "error") else None,
            evidence_hash=evidence_hash(db, e),
            author_user_id=ctx.user.id,
            idempotency_key=idempotency_key,
        )
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Запись изменилась. Обновите данные."}
        ) from None
    return decision_response(db, ctx, e)


def decision_response(db: Session, ctx: OrgContext, e: m.StopEvent, replayed: bool = False) -> dict:
    shift = e.shift
    calc = metrics.compute(shift_input(db, shift, with_cycles=False))
    events = shift_events(db, shift)
    cats = metrics.category_minutes(
        [
            ((x.end - x.start).total_seconds(), (current_decision(db, x).category if current_decision(db, x) else None))
            for x in events
        ]
    )
    return {
        "decision": decision_dict(current_decision(db, e)),
        "replayed": replayed,
        "pending_count": sum(1 for x in events if needs_attention(db, x)),
        "downtime_by_category_seconds": cats,
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }


# ---------------------------------------------------------------- прогоны эмулятора

FEED_TITLES = {
    "shifts": "Смена открыта, задание получено",
    "planned_breaks": "График перерыва",
    "state_changes": "Состояние станка",
    "messages": "Сообщение станка",
    "notes": "Запись мастера",
    "quality": "Сводка ОТК за смену",
    "shift_end": "Смена закрыта",
}
STATE_RU = {"RUN": "работа", "STOP": "остановка", "BREAK": "перерыв", "NO_SIGNAL": "нет связи"}


def _feed_text(r: m.RawRecord) -> str:
    p = r.payload
    if r.schema == "shifts":
        return f"{p['product']}, задание {p['target_good']} годных, цикл {p['ideal_cycle_s']} с × {p['active_cavities']} гнезда"
    if r.schema == "state_changes":
        return f"→ {STATE_RU.get(p['state'], p['state'])} ({p['record_id']})"
    if r.schema in ("messages",):
        return p["message"]
    if r.schema == "notes":
        return p["comment"]
    if r.schema == "quality":
        return f"произведено {p['produced']}, брак {p['rejected']}"
    if r.schema == "planned_breaks":
        return f"{p['start'][11:16]}–{p['end'][11:16]}"
    return ""


def get_run(db: Session, ctx: OrgContext, run_id: str) -> m.SimulationRun:
    run = db.get(m.SimulationRun, run_id)
    if run is None or run.organization_id != ctx.org.id:
        raise not_found("Прогон не найден.")
    if not ctx.can("scenarios.read", run_machine(db, run)):
        raise not_found("Прогон не найден.")
    return run


def run_machine(db: Session, run: m.SimulationRun) -> str:
    if run.kind == "scenario":
        return db.get(m.ScenarioVersion, run.scenario_version_id).spec["machine_id"]
    return db.get(m.Shift, run.template_shift_id).machine.external_id


def run_dict(db: Session, ctx: OrgContext, run: m.SimulationRun, with_feed: bool = True) -> dict:
    from .emulator import SPEEDS

    tpl = db.get(m.Shift, run.template_shift_id) if run.template_shift_id else None
    src = db.get(m.DataSource, run.source_id)
    replay_shift = db.scalar(select(m.Shift).where(m.Shift.source_id == src.id).order_by(m.Shift.start.desc()).limit(1))
    total = (run.virtual_end - run.virtual_start).total_seconds()
    machine = run_machine(db, run)
    out = {
        "id": run.id,
        "status": run.status,
        "speed": run.speed,
        "speeds": list(SPEEDS),
        "engine_version": run.engine_version,
        "virtual_start": iso(run.virtual_start),
        "virtual_end": iso(run.virtual_end),
        "virtual_now": iso(run.virtual_now),
        "progress": (run.virtual_now - run.virtual_start).total_seconds() / total if total else 1.0,
        "events_delivered": run.cursor,
        "events_total": run.events_total,
        "source": {"slug": src.slug, "title": src.title},
        "kind": run.kind,
        "machine": machine,
        "template": {
            "shift_id": tpl.id,
            "shift": tpl.external_id,
            "machine": tpl.machine.external_id,
            "source": db.get(m.DataSource, tpl.source_id).slug,
        }
        if tpl
        else None,
        "scenario": _scenario_info(db, run) if run.kind == "scenario" else None,
        "replay_shift_id": replay_shift.id if replay_shift else None,
        "owner": db.get(m.User, run.created_by).display_name,
        "can_control": run.created_by == ctx.user.id and ctx.can("runs.control_own", machine),
        "created_at": iso(run.created_at),
        "finished_at": iso(run.finished_at),
        "error": run.error,
    }
    if with_feed:
        counts = dict(
            db.execute(
                select(m.RawRecord.schema, func.count())
                .where(m.RawRecord.source_id == src.id)
                .group_by(m.RawRecord.schema)
            ).all()
        )
        rows = db.scalars(
            select(m.RawRecord)
            .where(m.RawRecord.source_id == src.id, m.RawRecord.schema != "cycles")
            .order_by(m.RawRecord.seq.desc())
            .limit(40)
        ).all()
        last_cycle = db.scalar(
            select(m.RawRecord)
            .where(m.RawRecord.source_id == src.id, m.RawRecord.schema == "cycles")
            .order_by(m.RawRecord.seq.desc())
            .limit(1)
        )
        out["counts"] = counts
        out["feed"] = [
            {
                "seq": r.seq,
                "type": r.schema,
                "title": FEED_TITLES.get(r.schema, r.schema),
                "text": _feed_text(r),
                "available_at": iso(r.available_at),
                "record_id": r.payload.get("record_id"),
            }
            for r in rows
        ]
        out["last_cycle"] = (
            {
                "no": int(last_cycle.payload["cycle_no"]),
                "end": last_cycle.payload["end"],
                "duration_s": float(last_cycle.payload["duration_s"]),
                "produced": int(last_cycle.payload["produced"]),
            }
            if last_cycle
            else None
        )
        if run.kind == "replay" and run.status == "completed" and replay_shift is not None:
            a = metrics.compute(shift_input(db, replay_shift))
            b = metrics.compute(shift_input(db, tpl))
            keys = (
                "produced",
                "rejected",
                "good",
                "run_seconds",
                "stop_seconds",
                "availability",
                "performance",
                "quality",
                "oee",
                "shortfall",
            )
            out["comparison"] = {
                "keys": {k: {"replay": a[k], "template": b[k]} for k in keys},
                "stop_events": {
                    "replay": len(shift_events(db, replay_shift)),
                    "template": len(shift_events(db, tpl)),
                },
                "identical": all(a[k] == b[k] for k in keys),
            }
    return out


# ---------------------------------------------------------------- эпизод замедления (экран 04)


def episode_detail(db: Session, ctx: OrgContext, shift: m.Shift, index: int) -> dict:
    inp = shift_input(db, shift)
    episodes = metrics.slowdown_episodes(inp)
    ep = next((e for e in episodes if e["index"] == index), None)
    if ep is None:
        raise not_found("Эпизод замедления не найден.")
    cycles = [c for c in inp.cycles if ep["first_cycle_no"] <= c.cycle_no <= ep["last_cycle_no"]]
    source = db.get(m.DataSource, shift.source_id)
    mx = shift.machine.external_id
    pad = timedelta(minutes=10)
    w_start, w_end = max(ep["start"] - pad, shift.start), min(ep["end"] + pad, inp.horizon)
    return {
        "context": {
            "shift_id": shift.id,
            "shift": shift.external_id,
            "machine": mx,
            "product": shift.product,
            "active_cavities": shift.active_cavities,
            "ideal_cycle_s": shift.ideal_cycle_s,
            "date": shift.start.astimezone(_tz()).date().isoformat(),
            "source": source.slug,
            "source_title": source.title,
            "shift_start": iso(shift.start),
            "shift_end": iso(shift.end),
        },
        "episode": {**ep, "start": iso(ep["start"]), "end": iso(ep["end"])},
        "total": len(episodes),
        "prev": index - 1 if index > 1 else None,
        "next": index + 1 if index < len(episodes) else None,
        "method": f"Циклы подряд дольше идеального ({shift.ideal_cycle_s:g} с) более чем на {int(metrics.SLOW_THRESHOLD * 100)}%; разрыв в циклах завершает эпизод.",
        "cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced} for c in cycles
        ],
        # окрестность для графика: эпизод ± 10 минут в пределах смены и известной истории
        "window": {"start": iso(w_start), "end": iso(w_end)},
        "window_cycles": [
            {"no": c.cycle_no, "end": iso(c.end), "duration_s": c.duration_s, "produced": c.produced}
            for c in inp.cycles
            if w_start <= c.end - timedelta(seconds=c.duration_s) and c.end <= w_end
        ],
        "evidence": interval_evidence(db, shift.id, ep["start"], ep["end"], ctx.user.id),
        "permissions": {"notes_create": ctx.can("notes.create", mx), "raw_read": ctx.can("sources.raw.read", mx)},
    }


def _note_bounds(shift: m.Shift, start: datetime, end: datetime):
    if start.tzinfo is None or end.tzinfo is None:
        raise HTTPException(
            422, {"code": "invalid_datetime", "message": "Время наблюдения должно быть со смещением (+05:00)."}
        )
    if not (shift.start <= start < end <= shift.end):
        raise HTTPException(
            422,
            {
                "code": "outside_shift_window",
                "message": "Интервал наблюдения должен лежать внутри смены, начало раньше конца.",
            },
        )


def _note_text(comment: str) -> str:
    text = comment.strip()
    if not text:
        raise HTTPException(422, {"code": "required", "message": "Опишите наблюдение."})
    return text


def create_note(db: Session, ctx: OrgContext, shift: m.Shift, start: datetime, end: datetime, comment: str) -> dict:
    ctx.require("notes.create", shift.machine.external_id)
    _note_bounds(shift, start, end)
    text = _note_text(comment)
    used = (
        db.scalar(
            select(func.count(func.distinct(m.MasterNote.record_id))).where(
                m.MasterNote.shift_id == shift.id, m.MasterNote.origin == "user"
            )
        )
        or 0
    )
    note = m.MasterNote(
        shift_id=shift.id,
        record_id=f"{shift.external_id}-U{used + 1}",
        revision=1,
        start=start,
        end=end,
        comment=text,
        origin="user",
        author_user_id=ctx.user.id,
    )
    db.add(note)
    db.commit()
    return {"note_id": note.id, "record_id": note.record_id, "revision": 1}


def revise_note(
    db: Session,
    ctx: OrgContext,
    note_id: str,
    comment: str,
    start: datetime | None,
    end: datetime | None,
    expected_revision: int,
) -> dict:
    """Своя заметка меняется только новой версией; прежняя остаётся, решения мастера не переписываются."""
    note = db.get(m.MasterNote, note_id)
    shift = db.get(m.Shift, note.shift_id) if note else None
    if note is None or shift.organization_id != ctx.org.id or not ctx.can("evidence.read", shift.machine.external_id):
        raise not_found("Заметка не найдена.")
    if note.origin != "user" or note.author_user_id != ctx.user.id:
        raise HTTPException(403, {"code": "forbidden", "message": "Изменить можно только свою заметку."})
    ctx.require("notes.revise_own", shift.machine.external_id)
    latest = db.scalar(
        select(func.max(m.MasterNote.revision)).where(
            m.MasterNote.shift_id == shift.id, m.MasterNote.record_id == note.record_id
        )
    )
    if expected_revision != latest:
        raise HTTPException(
            409,
            {
                "code": "version_conflict",
                "message": "Заметка изменилась. Обновите данные.",
                "details": {"current_revision": latest},
            },
        )
    start, end = start or note.start, end or note.end
    _note_bounds(shift, start, end)
    new = m.MasterNote(
        shift_id=shift.id,
        record_id=note.record_id,
        revision=latest + 1,
        start=start,
        end=end,
        comment=_note_text(comment),
        origin="user",
        author_user_id=ctx.user.id,
    )
    db.add(new)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            409, {"code": "version_conflict", "message": "Заметка изменилась. Обновите данные."}
        ) from None
    return {"note_id": new.id, "record_id": new.record_id, "revision": new.revision}


# ---------------------------------------------------------------- сводка руководителя (экран 16)


def overview_summary(db: Session, ctx: OrgContext, source: m.DataSource, day: str | None) -> dict:
    """Сводка разрешённых станков за день. Детали разных изделий не суммируются; OEE не усредняется.

    Общие числа — только сопоставимые: количество станков и смен, смены ниже задания (по полным данным),
    суммарные машинные минуты простоя. Неполные смены показываются отдельно и не считаются «ниже задания».
    """
    allowed = ctx.machines_with("production.read")
    all_shifts = [
        sh
        for sh in db.scalars(
            select(m.Shift)
            .where(m.Shift.organization_id == ctx.org.id, m.Shift.source_id == source.id)
            .order_by(m.Shift.start)
        )
        if sh.machine.external_id in allowed
    ]
    dates = sorted({sh.start.astimezone(_tz()).date().isoformat() for sh in all_shifts})
    if day is None:
        day = dates[-1] if dates else None
    elif day not in dates and dates:
        raise HTTPException(
            404,
            {"code": "no_shifts_for_date", "message": "За эту дату нет доступных смен.", "details": {"dates": dates}},
        )
    shifts = [sh for sh in all_shifts if sh.start.astimezone(_tz()).date().isoformat() == day]

    rows = []
    for sh in shifts:
        inp = shift_input(db, sh)
        calc = metrics.compute(inp)
        events = shift_events(db, sh)
        pending = [e for e in events if needs_attention(db, e)]
        episodes = metrics.slowdown_episodes(inp)
        rows.append(
            {
                "shift_id": sh.id,
                "shift": sh.external_id,
                "machine": sh.machine.external_id,
                "product": sh.product,
                "complete": calc["complete"],
                "open": calc["open"],
                "incomplete_reasons": calc["incomplete_reasons"],
                "good": calc["good"],
                "target_good": sh.target_good,
                "fulfillment": calc["fulfillment"],
                "shortfall": calc["shortfall"],
                "oee": calc["oee"],
                "stop_seconds": calc["stop_seconds"],
                "no_signal_seconds": calc["no_signal_seconds"],
                "stops": len(events),
                "pending_events": len(pending),
                "slowdown_episodes": len(episodes),
                "slowdown_units": calc["losses"]["slowdown_units"] if calc["losses"] else None,
            }
        )
    rows.sort(key=lambda r: (r["machine"], r["shift"]))

    below = [r for r in rows if r["complete"] and r["shortfall"] and r["shortfall"] > 0]
    incomplete = [r for r in rows if not r["complete"]]
    attention = []
    worst = min(below, key=lambda r: r["fulfillment"], default=None)
    if worst:
        parts = []
        if worst["stops"]:
            parts.append("остановки")
        if worst["slowdown_episodes"]:
            parts.append("замедления")
        attention.append(
            {
                "kind": "below_target",
                "machine": worst["machine"],
                "shift": worst["shift"],
                "shift_id": worst["shift_id"],
                "title": f"{worst['machine']}: ниже выполнение задания",
                "text": f"Проверьте {' и '.join(parts)}." if parts else "Проверьте смену.",
            }
        )
    for r in incomplete:
        if r["open"]:
            text = "Смена ещё идёт: итог появится после закрытия."
        elif r["no_signal_seconds"]:
            text = f"Нет связи {round(r['no_signal_seconds'] / 60)} мин — итоговый OEE и выполнение задания неизвестны."
        else:
            text = "Сводка качества неполная — итоговые показатели неизвестны."
        attention.append(
            {
                "kind": "incomplete",
                "machine": r["machine"],
                "shift": r["shift"],
                "shift_id": r["shift_id"],
                "title": f"{r['machine']}: неполные данные",
                "text": text,
            }
        )

    pending_total = sum(r["pending_events"] for r in rows)
    first_pending = next((r["shift_id"] for r in rows if r["pending_events"]), None)
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "date": day,
            "dates": dates,
            "view": "machines",
        },
        "as_of": iso(utcnow()),
        "totals": {
            "machines": len({r["machine"] for r in rows}),
            "shifts": len(rows),
            "below_target": len(below),
            "incomplete": len(incomplete),
            # машинные минуты простоя складываются корректно; детали разных изделий — нет
            "downtime_machine_seconds": sum(r["stop_seconds"] for r in rows),
            "products": sorted({r["product"] for r in rows}),
        },
        "machines": rows,
        "attention": attention,
        "pending_events": {"count": pending_total, "first_shift_id": first_pending},
        "all_shifts": [
            {
                "shift_id": sh.id,
                "shift": sh.external_id,
                "machine": sh.machine.external_id,
                "date": sh.start.astimezone(_tz()).date().isoformat(),
                "product": sh.product,
            }
            for sh in all_shifts
        ],
        "permissions": {"decide": ctx.can_any("decisions.confirm")},
    }


# ---------------------------------------------------------------- сценарий и прогноз (экраны 06, 07)


def _scenario_info(db: Session, run: m.SimulationRun) -> dict:
    from . import generator

    ver = db.get(m.ScenarioVersion, run.scenario_version_id)
    plans = generator.schedule(ver.spec, run.start_date)
    done = sum(1 for p in plans if p.end <= run.virtual_now)
    current = next((p for p in plans if p.end > run.virtual_now), None)
    return {
        "version_id": ver.id,
        "draft_id": ver.draft_id,
        "version": ver.version,
        "name": ver.spec["name"],
        "spec": ver.spec,
        "description": ver.description,
        "effects_origin": ver.effects_origin,
        "seed": run.seed,
        "start_date": run.start_date,
        "generator_version": generator.GENERATOR_VERSION,
        "days_total": len(plans),
        "days_done": done,
        "day_now": min(done + 1, len(plans)),
        "next_shift": {"shift": current.shift_id, "start": iso(current.start), "end": iso(current.end)}
        if current
        else None,
    }


def _evaluation_dict(ev: m.ForecastEvaluation | None) -> dict | None:
    if ev is None:
        return None
    return {
        "status": ev.status,
        "actual_good": ev.actual_good,
        "abs_error": ev.abs_error,
        "in_range": ev.in_range,
        "reason": ev.reason,
        "evaluated_at": iso(ev.evaluated_at),
    }


def forecast_dict(db: Session, f: m.Forecast) -> dict:
    ev = db.scalar(select(m.ForecastEvaluation).where(m.ForecastEvaluation.forecast_id == f.id))
    target_shift = db.scalar(
        select(m.Shift)
        .join(m.SimulationRun, m.SimulationRun.source_id == m.Shift.source_id)
        .where(m.SimulationRun.id == f.run_id, m.Shift.external_id == f.target_shift)
    )
    return {
        "id": f.id,
        "run_id": f.run_id,
        "issued_at": iso(f.issued_at),
        "cutoff": iso(f.cutoff),
        "target_shift": f.target_shift,
        "target_start": iso(f.target_start),
        "target_end": iso(f.target_end),
        "target_good": f.target_good,
        # ссылка на результат целевой смены — только после её проверки, чтобы не подталкивать к будущему
        "target_shift_id": target_shift.id if target_shift is not None and ev is not None else None,
        "model_version": f.model_version,
        "predicted_good": f.predicted_good,
        "range_low": f.range_low,
        "range_high": f.range_high,
        "n_observations": f.n_observations,
        "basis": f.basis,
        "evaluation": _evaluation_dict(ev),
    }


def forecast_view(db: Session, ctx: OrgContext, run: m.SimulationRun) -> dict:
    """Наблюдения до текущего момента часов прогона, выпущенные прогнозы и факторы — без будущего."""
    from . import forecasting

    hist = forecasting.history(db, run.source_id, run.virtual_now)
    forecasts = db.scalars(
        select(m.Forecast).where(m.Forecast.run_id == run.id).order_by(m.Forecast.target_start)
    ).all()
    fd = [forecast_dict(db, f) for f in forecasts]
    current = next((f for f in reversed(fd) if f["evaluation"] is None), None)
    checked = [f for f in fd if f["evaluation"] and f["evaluation"]["status"] == "evaluated"]
    complete = [h for h in hist if h["complete"]]
    return {
        "as_of": iso(run.virtual_now),
        "observations": [
            {
                "shift": h["shift"],
                "shift_id": h["shift_id"],
                "date": h["start"].astimezone(_tz()).date().isoformat(),
                "good": h["good"],
                "complete": h["complete"],
                "target_good": h["target_good"],
                "incomplete_reasons": h["incomplete_reasons"],
            }
            for h in hist
        ],
        "forecasts": fd,
        "current": current,
        "summary": {
            "issued": len(fd),
            "evaluated": len(checked),
            "in_range": sum(1 for f in checked if f["evaluation"]["in_range"]),
            "deferred": sum(1 for f in fd if f["evaluation"] and f["evaluation"]["status"] == "deferred"),
            "pending": sum(1 for f in fd if f["evaluation"] is None),
            "mean_abs_error": (sum(f["evaluation"]["abs_error"] for f in checked) / len(checked)) if checked else None,
        },
        "history_needed": max(0, forecasting.MIN_HISTORY - len(complete)),
        "min_history": forecasting.MIN_HISTORY,
        "model_version": forecasting.MODEL_VERSION,
        "factors": forecasting.factors(db, run.source_id, run.virtual_now),
    }


def get_forecast(db: Session, ctx: OrgContext, forecast_id: str) -> m.Forecast:
    f = db.get(m.Forecast, forecast_id)
    if f is None or f.organization_id != ctx.org.id:
        raise not_found("Прогноз не найден.")
    get_run(db, ctx, f.run_id)  # та же проверка области, что у прогона
    return f


def list_forecasts(db: Session, ctx: OrgContext) -> list[dict]:
    out = []
    for run in db.scalars(
        select(m.SimulationRun)
        .where(m.SimulationRun.organization_id == ctx.org.id, m.SimulationRun.kind == "scenario")
        .order_by(m.SimulationRun.created_at.desc())
    ):
        if not ctx.can("scenarios.read", run_machine(db, run)):
            continue
        fs = db.scalars(select(m.Forecast).where(m.Forecast.run_id == run.id).order_by(m.Forecast.target_start)).all()
        out.append({"run": run_dict(db, ctx, run, with_feed=False), "forecasts": [forecast_dict(db, f) for f in fs]})
    return out
