"""События остановок: доступ к событию, строка очереди мастера и карточка события (экран 03).

Собирает свидетельства, оценки ИИ и решения мастера в ответ API; сами правила — в evidence,
assessments и decisions. Доступ проверяется по станку смены через OrgContext; чужое и недоступное
событие дают одинаковый 404 (adr/0007-server-side-authorization-with-scopes.md).
"""

from __future__ import annotations

from datetime import date

from sqlalchemy import Date, func, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.models.equipment import Machine
from app.db.models.investigations import CauseAssessment, HumanProposal, MasterDecision
from app.db.models.shifts import Shift, StopEvent
from app.db.models.sources import DataSource
from app.investigations.assessments import assessment_dict, latest_assessment
from app.investigations.decision_queries import current_decision, decision_dict, needs_review
from app.investigations.evidence import assessment_input, evidence_for
from app.investigations.policy import review_status
from app.investigations.proposals import list_proposals
from app.shifts.queries import shift_input, state_rows


def event_permissions(ctx: OrgContext, machine_ext: str) -> dict:
    """Какие действия над остановками станка доступны пользователю — только для показа кнопок.

    Решение всё равно принимает сервер при самом действии (ctx.require в соответствующей функции).
    """
    return {
        "propose": ctx.can("decisions.propose", machine_ext),
        "decide": ctx.can("decisions.confirm", machine_ext),
        "ask_ai": ctx.can("ai.ask", machine_ext),
        "raw_read": ctx.can("sources.raw.read", machine_ext),
    }


def event_row(db: Session, e: StopEvent) -> dict:
    """Строка события остановки: интервал, длительность (секунды), статус разбора, оценка ИИ и решение.

    Интервал передаётся в формате ISO 8601 для очереди, карточки и сводки смены.
    """
    latest = latest_assessment(db, e)
    assessment = None
    if latest:
        current_hash = None
        if latest.status not in {"running", "error"}:
            current_hash = assessment_input(e, evidence_for(db, e)).input_hash()
        assessment = assessment_dict(latest, current_hash)
    return _event_summary(db, e, current_decision(db, e), assessment)


def _event_summary(db: Session, e: StopEvent, decision: MasterDecision | None, assessment: dict | None) -> dict:
    """Данные строки по конкретным версиям решения и оценки, прочитанным вызывающей операцией."""
    # отпечаток свидетельств нужен только для сравнения с решением, без решения его не считаем
    changed = decision is not None and needs_review(db, e, decision)
    return {
        "id": e.id,
        "record_id": e.state_record_id,
        "shift_id": e.shift_id,
        "shift": e.shift.external_id,
        "machine": e.shift.machine.external_id,
        "start": iso(e.start),
        "end": iso(e.end),
        "duration_seconds": (e.end - e.start).total_seconds(),
        "active_proposal_count": db.scalar(
            select(func.count())
            .select_from(HumanProposal)
            .where(HumanProposal.event_id == e.id, HumanProposal.withdrawn_at.is_(None))
        ),
        "review_status": review_status(decision is not None, changed, assessment["status"] if assessment else None),
        "assessment": assessment,
        "decision": decision_dict(decision),
    }


def get_event(db: Session, ctx: OrgContext, event_id: str, permission: str = "evidence.read") -> StopEvent:
    """Событие остановки с проверкой права permission на станок смены.

    Чужая организация, станок вне области и отсутствующее событие — одинаковый 404 (ADR-0007).
    Маршруты действий запрашивают production.read, а право на само действие проверяет сервисная
    функция: так «видно, но нельзя» даёт 403, а «не видно» — 404.
    """
    event = db.get(StopEvent, event_id)
    if event is None or event.organization_id != ctx.org.id or not ctx.can(permission, event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    return event


def visible_queue_events(ctx: OrgContext, source: DataSource, shift_id: str | None, day: date | None):
    """Общая область REST-очереди и её SSE, включая местную дату начала ночной смены."""
    allowed = ctx.machines_with("production.read")
    query = (
        select(StopEvent)
        .join(StopEvent.shift)
        .join(Shift.machine)
        .where(
            StopEvent.organization_id == ctx.org.id, StopEvent.source_id == source.id, Machine.external_id.in_(allowed)
        )
    )
    if day is not None:
        # Ночная смена целиком относится к дню её начала, как в сводке руководителя.
        shift_day = func.timezone(get_settings().display_tz, Shift.start).cast(Date)
        query = query.where(shift_day == day)
    if shift_id:
        query = query.where(StopEvent.shift_id == shift_id)
    return query


def list_events(
    db: Session, ctx: OrgContext, source: DataSource, shift_id: str | None, status: str | None, day: date | None = None
) -> list[dict]:
    """Очередь остановок источника по доступным станкам (production.read), в порядке начала.

    status — фильтр по review_status; all или None — без фильтра. Фильтр pending включает и
    needs_review: событие, вернувшееся на пересмотр, снова стоит в очереди «На проверке».
    """
    query = visible_queue_events(ctx, source, shift_id, day)
    out = []
    for event in db.scalars(query.order_by(StopEvent.start)):
        row = event_row(db, event)
        row_status = row["review_status"]
        if status and status != "all":
            matches = row_status == status or (status == "pending" and row_status == "needs_review")
            if not matches:
                continue
        out.append(row)
    return out


def event_detail(db: Session, ctx: OrgContext, e: StopEvent) -> dict:
    """Карточка остановки (экран 03): свидетельства, состояния смены, история решений и оценок ИИ.

    version — текущая версия решения (0 — решения нет); её клиент присылает как expected_version
    при сохранении (ADR-0006). Состояния показываются только до границы известного источника.
    """
    history = db.scalars(
        select(MasterDecision).where(MasterDecision.event_id == e.id).order_by(MasterDecision.revision)
    ).all()
    assessments = db.scalars(
        select(CauseAssessment)
        .where(CauseAssessment.event_id == e.id)
        .order_by(CauseAssessment.created_at, CauseAssessment.id)
    ).all()
    # Другой мастер может принять решение между SELECT. Номер версии и вердикт должны
    # происходить из одной прочитанной истории, иначе клиент подтвердит невидимую ему правку.
    current = history[-1] if history else None
    editor_id = ctx.user.id if ctx.can("notes.revise_own", e.shift.machine.external_id) else None
    evidence = evidence_for(db, e, editor_id)
    current_hash = assessment_input(e, evidence).input_hash() if assessments else None
    assessment_history = [assessment_dict(a, current_hash) for a in assessments]
    row = _event_summary(db, e, current, assessment_history[-1] if assessment_history else None)
    shift = shift_input(db, e.shift, with_cycles=False)
    return {
        **row,
        "source": db.get(DataSource, e.source_id).slug,
        "product": e.shift.product,
        "evidence": evidence,
        "states": state_rows(shift.states, shift.horizon),
        "proposals": list_proposals(
            db, e.id, ctx.user.id if ctx.can("decisions.propose", e.shift.machine.external_id) else None
        ),
        "decision_history": [decision_dict(d) for d in history],
        "assessment_history": assessment_history,
        "version": current.revision if current else 0,
        "permissions": event_permissions(ctx, e.shift.machine.external_id),
    }
