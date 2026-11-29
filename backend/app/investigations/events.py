"""События остановок: доступ к событию, строка очереди мастера и карточка события (экран 03).

Собирает свидетельства, оценки ИИ и решения мастера в ответ API; сами правила — в evidence,
assessments и decisions. Доступ проверяется по станку смены через OrgContext; чужое и недоступное
событие дают одинаковый 404 (adr/0007-server-side-authorization-with-scopes.md).
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.models.investigations import CauseAssessment, MasterDecision, StopEvent
from app.db.models.shifts import StateObservation
from app.db.models.sources import DataSource
from app.investigations.assessments import assessment_dict, latest_assessment
from app.investigations.decision_queries import current_decision
from app.investigations.decisions import decision_dict, review_status
from app.investigations.evidence import evidence_for, evidence_hash
from app.shifts.queries import state_rows
from app.sources.queries import source_clock


def _action_permissions(ctx: OrgContext, machine_ext: str) -> dict:
    """Какие действия над остановками станка доступны пользователю — только для показа кнопок.

    Решение всё равно принимает сервер при самом действии (ctx.require в соответствующей функции).
    """
    return {
        "decide": ctx.can("decisions.confirm", machine_ext),
        "ask_ai": ctx.can("ai.ask", machine_ext),
        "raw_read": ctx.can("sources.raw.read", machine_ext),
    }


def event_row(db: Session, e: StopEvent) -> dict:
    """Строка события остановки: интервал, длительность (секунды), статус разбора, оценка ИИ и решение.

    Содержит служебные start_dt / end_dt (datetime) для расчётов внутри модуля; перед отдачей
    наружу они удаляются (_without_datetimes).
    """
    decision = current_decision(db, e)
    assessment = latest_assessment(db, e)
    # отпечаток свидетельств нужен только для сравнения с решением, без решения его не считаем
    current_evidence = evidence_hash(db, e) if decision is not None else None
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
        "review_status": review_status(decision, assessment, current_evidence),
        "assessment": assessment_dict(db, assessment, e),
        "decision": decision_dict(decision),
    }


def _without_datetimes(row: dict) -> dict:
    """Убирает из строки event_row служебные datetime-поля, которые не сериализуются в ответ."""
    row.pop("start_dt")
    row.pop("end_dt")
    return row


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


def list_events(
    db: Session, ctx: OrgContext, source: DataSource, shift_id: str | None, status: str | None
) -> list[dict]:
    """Очередь остановок источника по доступным станкам (production.read), в порядке начала.

    status — фильтр по review_status; all или None — без фильтра. Фильтр pending включает и
    needs_review: событие, вернувшееся на пересмотр, снова стоит в очереди «На проверке».
    """
    allowed = ctx.machines_with("production.read")
    query = select(StopEvent).where(StopEvent.organization_id == ctx.org.id, StopEvent.source_id == source.id)
    if shift_id:
        query = query.where(StopEvent.shift_id == shift_id)
    out = []
    for event in db.scalars(query.order_by(StopEvent.start)):
        if event.shift.machine.external_id not in allowed:
            continue
        row = _without_datetimes(event_row(db, event))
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
    row = _without_datetimes(event_row(db, e))
    history = db.scalars(
        select(MasterDecision).where(MasterDecision.event_id == e.id).order_by(MasterDecision.revision)
    ).all()
    assessments = db.scalars(
        select(CauseAssessment).where(CauseAssessment.event_id == e.id).order_by(CauseAssessment.created_at)
    ).all()
    states = db.scalars(
        select(StateObservation).where(StateObservation.shift_id == e.shift_id).order_by(StateObservation.start)
    ).all()
    return {
        **row,
        "source": db.get(DataSource, e.source_id).slug,
        "product": e.shift.product,
        "evidence": evidence_for(db, e, ctx.user.id),
        "states": state_rows(states, source_clock(db, e.source_id) or e.shift.end),
        "decision_history": [decision_dict(d) for d in history],
        "assessment_history": [assessment_dict(db, a, e) for a in assessments],
        "version": history[-1].revision if history else 0,
        "permissions": _action_permissions(ctx, e.shift.machine.external_id),
    }
