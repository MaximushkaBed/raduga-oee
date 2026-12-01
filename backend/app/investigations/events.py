"""События остановок: доступ к событию, строка очереди мастера и карточка события (экран 03).

Собирает свидетельства, оценки ИИ и решения мастера в ответ API; сами правила — в evidence,
assessments и decisions. Доступ проверяется по станку смены через OrgContext; чужое и недоступное
событие дают одинаковый 404 (adr/0007-server-side-authorization-with-scopes.md).
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Sequence
from datetime import date

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.crud import investigations as investigations_crud
from app.db.crud import repairs as repair_crud
from app.db.crud import shifts as shifts_crud
from app.db.crud import sources as sources_crud
from app.db.crud.assessments import EventAssessments, latest_assessments
from app.db.crud.decisions import EventDecisions, latest_for_events
from app.db.crud.proposals import EventProposals, active_counts_by_revision
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import StopEvent
from app.db.models.sources import DataSource
from app.investigations.assessments import assessment_dict
from app.investigations.decision_queries import decision_dict
from app.investigations.evidence import assessment_input, evidence_for, records_hash
from app.investigations.local_cause import local_cause_hint
from app.investigations.policy import review_status
from app.investigations.proposals import proposal_dict
from app.investigations.repairs import order_views
from app.investigations.review import requires_review, review_evidence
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


def event_rows(db: Session, events: Sequence[StopEvent]) -> list[dict]:
    """Оценки, решения мастера и счётчики предложений загружаются сразу для всех доступных строк."""
    event_ids = [e.id for e in events]
    counts = active_counts_by_revision(db, event_ids)
    decisions = latest_for_events(db, event_ids)
    assessments = latest_assessments(db, event_ids)
    assessed = [event_id for event_id, latest in assessments.items() if latest.status not in {"running", "error"}]
    evidence = review_evidence(db, decisions, counts, assessed)
    rows = []
    for e in events:
        records = evidence.get(e.id, [])
        latest = assessments.get(e.id)
        assessment = None
        if latest:
            current_hash = (
                assessment_input(e, records).input_hash() if latest.status not in {"running", "error"} else None
            )
            assessment = assessment_dict(latest, current_hash)
        rows.append(_event_summary(e, decisions.get(e.id), assessment, counts.get(e.id, {}), records))
    return rows


def _event_summary(
    e: StopEvent, decision: MasterDecision | None, assessment: dict | None, counts: dict[int, int], evidence: list[dict]
) -> dict:
    """Статус очереди и карточки по уже прочитанным ревизиям и свидетельствам."""
    changed = decision is not None and requires_review(decision, decision.revision in counts, evidence)
    return {
        "id": e.id,
        "record_id": e.state_record_id,
        "shift_id": e.shift_id,
        "shift": e.shift.external_id,
        "machine": e.shift.machine.external_id,
        "start": iso(e.start),
        "end": iso(e.end),
        "duration_seconds": (e.end - e.start).total_seconds(),
        "active_proposal_count": sum(counts.values()),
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
    event = shifts_crud.get_stop_event(db, event_id)
    if event is None or event.organization_id != ctx.org.id or not ctx.can(permission, event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    return event


def visible_queue_events(ctx: OrgContext, source: DataSource, shift_id: str | None, day: date | None):
    """Общая область REST-очереди и её SSE, включая местную дату начала ночной смены."""
    allowed = ctx.machines_with("production.read")
    return investigations_crud.queue_query(ctx.org.id, source.id, allowed, shift_id, day, get_settings().display_tz)


def list_events(
    db: Session, ctx: OrgContext, source: DataSource, shift_id: str | None, status: str | None, day: date | None = None
) -> list[dict]:
    """Очередь остановок источника по доступным станкам (production.read), в порядке начала.

    status — фильтр по review_status; all или None — без фильтра. Фильтр pending включает и
    needs_review: событие, вернувшееся на пересмотр, снова стоит в очереди «На проверке».
    """
    query = visible_queue_events(ctx, source, shift_id, day)
    if status == "repair":
        query = repair_crud.open_events(query)
    out = []
    for row in event_rows(db, investigations_crud.queue_stops(db, query)):
        row_status = row["review_status"]
        if status and status not in {"all", "repair"}:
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
    history = EventDecisions(db, e.id).history()
    assessments = EventAssessments(db, e.id).history()
    # Другой мастер может принять решение между SELECT. Номер версии и вердикт должны
    # происходить из одной прочитанной истории, иначе клиент подтвердит невидимую ему правку.
    current = history[-1] if history else None
    editor_id = ctx.user.id if ctx.can("notes.revise_own", e.shift.machine.external_id) else None
    evidence = evidence_for(db, e, editor_id)
    current_hash = assessment_input(e, evidence).input_hash() if assessments else None
    assessment_history = [assessment_dict(a, current_hash) for a in assessments]
    proposal_editor = ctx.user.id if ctx.can("decisions.propose", e.shift.machine.external_id) else None
    proposals = EventProposals(db, e.id).history()
    row = _event_summary(
        e,
        current,
        assessment_history[-1] if assessment_history else None,
        Counter(p.decision_revision for p in proposals if p.is_active),
        evidence,
    )
    machine = e.shift.machine.external_id
    repairs = order_views(
        repair_crud.event_steps(db, e.id), ctx.user.id if ctx.can("repairs.execute", machine) else None
    )
    shift = shift_input(db, e.shift, with_cycles=False)
    return {
        **row,
        "repairs": repairs,
        "can_assign_repair": ctx.can("repairs.assign", machine)
        and row["review_status"] == "confirmed"
        and all(order.decision_revision != current.revision for order in repairs),
        "source": sources_crud.get_data_source(db, e.source_id).slug,
        "product": e.shift.product,
        "evidence": evidence,
        "local_cause_hint": local_cause_hint(evidence),
        "evidence_hash": records_hash(evidence),
        "shift_start": iso(e.shift.start),
        "shift_end": iso(e.shift.end),
        "states": state_rows(shift.states, shift.horizon),
        "proposals": [proposal_dict(p, proposal_editor) for p in proposals],
        "decision_history": [decision_dict(d) for d in history],
        "assessment_history": assessment_history,
        "version": current.revision if current else 0,
        "permissions": event_permissions(ctx, e.shift.machine.external_id),
    }
