"""Решение мастера о причине остановки (ADR-0006): версии, оптимистическая блокировка, идемпотентность.

Решение не переписывается, а добавляется новой версией; устаревшая ожидаемая версия даёт 409
version_conflict. Здесь же правила «ждёт мастера» по сравнению решения с текущими свидетельствами.
Минуты по причинам считает app.shifts.metrics, здесь они не дублируются.
"""

from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import _version_conflict
from app.core.timezone import iso
from app.db.models.investigations import CauseAssessment, MasterDecision, StopEvent
from app.db.models.shifts import Shift
from app.investigations.assessments import CATEGORY_TITLES, latest_assessment
from app.investigations.evidence import evidence_hash
from app.shifts import metrics
from app.shifts.queries import shift_events, shift_input


def current_decision(db: Session, event: StopEvent) -> MasterDecision | None:
    """Действующее решение мастера — версия с наибольшим revision; None — решения нет."""
    return db.scalar(
        select(MasterDecision)
        .where(MasterDecision.event_id == event.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
    )


def review_status(
    decision: MasterDecision | None, assessment: CauseAssessment | None, current_evidence: str | None = None
) -> str:
    """Статус разбора события для очереди мастера.

    - confirmed — есть решение, свидетельства с тех пор не менялись;
    - needs_review — есть решение, но появились новые свидетельства (current_evidence — текущий evidence_hash);
    - needs_clarification — решения нет, а ИИ нашёл противоречие в записях;
    - pending — решения нет.
    """
    if decision is not None:
        # Новое свидетельство после решения не переписывает вердикт, но возвращает событие на пересмотр.
        if decision.evidence_hash and current_evidence and decision.evidence_hash != current_evidence:
            return "needs_review"
        return "confirmed"
    if assessment is not None and assessment.status == "needs_clarification":
        return "needs_clarification"
    return "pending"


def needs_attention(db: Session, e: StopEvent) -> bool:
    """Событие ждёт мастера: решения нет или после решения появились новые свидетельства.

    Решения, сохранённые до появления evidence_hash (поле пустое), считаются окончательными.
    """
    decision = current_decision(db, e)
    return decision is None or (decision.evidence_hash is not None and decision.evidence_hash != evidence_hash(db, e))


def pending_count(db: Session, shift: Shift) -> int:
    """Сколько остановок смены ждут мастера (см. needs_attention)."""
    return sum(1 for ev in shift_events(db, shift) if needs_attention(db, ev))


def decision_dict(d: MasterDecision | None) -> dict | None:
    """Версия решения мастера для ответа API; based_on_assessment_id — оценка ИИ, которую мастер видел."""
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


def save_decision(
    db: Session,
    ctx: OrgContext,
    e: StopEvent,
    category: str,
    comment: str | None,
    expected_version: int,
    idempotency_key: str | None,
) -> dict:
    """Сохраняет решение мастера о причине остановки новой версией и возвращает пересчитанные итоги.

    Правила:
    - нужно decisions.confirm на станок, иначе 403 (событие при этом видно);
    - category — из закрытого списка, иначе 422 invalid_category;
    - повтор с тем же Idempotency-Key от того же автора возвращает прежний результат (replayed=True)
      без второй версии;
    - expected_version должен совпадать с текущей версией (0 — решения нет), иначе 409 version_conflict;
      уникальность (событие, revision) в БД страхует от гонки между проверкой и вставкой;
    - решение запоминает отпечаток свидетельств и оценку ИИ, на которую мастер мог опереться
      (только завершённую без ошибки).
    Общий простой и OEE от решения не зависят — это видно в invariants ответа.
    """
    ctx.require("decisions.confirm", e.shift.machine.external_id)
    if category not in CATEGORY_TITLES:
        raise HTTPException(422, {"code": "invalid_category", "message": "Неизвестная категория причины."})
    if idempotency_key:
        prev = db.scalar(
            select(MasterDecision).where(
                MasterDecision.event_id == e.id,
                MasterDecision.author_user_id == ctx.user.id,
                MasterDecision.idempotency_key == idempotency_key,
            )
        )
        if prev is not None:
            return decision_response(db, ctx, e, replayed=True)
    current = current_decision(db, e)
    version = current.revision if current else 0
    if expected_version != version:
        raise _version_conflict("Запись изменилась. Обновите данные.", {"current_version": version})
    assessment = latest_assessment(db, e)
    usable_assessment = assessment if assessment and assessment.status not in ("running", "error") else None
    db.add(
        MasterDecision(
            event_id=e.id,
            revision=version + 1,
            category=category,
            comment=(comment or "").strip() or None,
            based_on_assessment_id=usable_assessment.id if usable_assessment else None,
            evidence_hash=evidence_hash(db, e),
            author_user_id=ctx.user.id,
            idempotency_key=idempotency_key,
        )
    )
    try:
        db.commit()
    except IntegrityError:
        # Параллельное сохранение успело вставить ту же версию: для клиента это тот же конфликт.
        db.rollback()
        raise _version_conflict("Запись изменилась. Обновите данные.") from None
    return decision_response(db, ctx, e)


def decision_response(db: Session, ctx: OrgContext, e: StopEvent, replayed: bool = False) -> dict:
    """Ответ на сохранение решения: действующее решение, очередь смены и распределение простоя.

    downtime_by_category_seconds — секунды по причинам; «подтверждённые + на проверке» = общий STOP.
    invariants — общий простой (секунды) и OEE (доля 0..1) смены: по ним видно, что смена причины
    перераспределяет минуты, но не меняет итоги (ADR-0006).
    """
    shift = e.shift
    calc = metrics.compute(shift_input(db, shift, with_cycles=False))
    events = shift_events(db, shift)
    stops = []
    for ev in events:
        decision = current_decision(db, ev)
        stops.append(((ev.end - ev.start).total_seconds(), decision.category if decision else None))
    return {
        "decision": decision_dict(current_decision(db, e)),
        "replayed": replayed,
        "pending_count": sum(1 for ev in events if needs_attention(db, ev)),
        "downtime_by_category_seconds": metrics.category_minutes(stops),
        "invariants": {"stop_seconds": calc["stop_seconds"], "oee": calc["oee"]},
    }
