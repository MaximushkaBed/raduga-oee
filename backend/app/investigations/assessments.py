"""Оценка ИИ причины остановки (ADR-0005): постановка в очередь, аренда попытки, результат, вид для API.

Очередь — сами записи CauseAssessment в статусе running (ADR-0015). API только ставит оценку в
очередь и отвечает 202; модель вызывает отдельный процесс app.investigations.worker. Попытку
исполнитель берёт короткой транзакцией с FOR UPDATE SKIP LOCKED и арендой (lease_token, lease_until),
вызывает модель без открытого соединения с БД и пишет итог только при совпадении lease_token —
запоздалый владелец, чья аренда истекла и перешла другому, ничего не меняет.

Модель не вызывается напрямую: запрос и проверка ответа — в app.investigations.ai. Здесь пишутся
только записи оценок; исходные данные не меняются (adr/0003-immutable-source-records.md).
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import timedelta
from time import monotonic

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import Settings, get_settings
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.base import new_id
from app.db.crud import assessments as assessment_crud
from app.db.crud.assessments import EventAssessments
from app.db.crud.investigations import lock_scoped_stop
from app.db.models.investigations import CauseAssessment
from app.db.models.shifts import StopEvent
from app.db.session import session_factory
from app.investigations import ai
from app.investigations.evidence import assessment_input, evidence_for, evidence_for_events
from app.investigations.policy import CATEGORY_TITLES
from app.llm import provider
from app.llm.port import ModelError
from app.observability import log_event

log = logging.getLogger("raduga.assessments")

# Аренда одной попытки. Больше тайм-аута адаптера модели (35 с) с большим запасом: живой исполнитель
# успевает записать итог, а упавший освобождает задание не позже этого срока (review.md, п. 3).
ASSESSMENT_LEASE = timedelta(minutes=5)
# Не больше стольких вызовов модели на одну оценку: падения исполнителя и временные отказы провайдера.
MAX_ATTEMPTS = 3
# Выдержка перед повтором после временного отказа провайдера; растёт с номером попытки.
RETRY_DELAY = timedelta(seconds=15)
IMPORT_BATCH_SIZE = 20
# Отказы, после которых повтор имеет смысл. Остальные коды (нет ключа, отказ модели, неверный ответ)
# повтор не исправит — они сразу становятся итогом.
RETRYABLE_CODES = frozenset({"connection_error", "rate_limited", "provider_error"})

_EXHAUSTED = f"Анализ прерван: исполнитель не завершил его за {MAX_ATTEMPTS} попытки. Запустите повторно."


def assessment_dict(a: CauseAssessment, current_input_hash: str | None) -> dict:
    """Оценка ИИ для ответа API: вывод модели, происхождение (провайдер, модели, версия промпта) и ошибка.

    stale=True — свидетельства изменились после анализа: оценка остаётся в истории, но мастер видит,
    что она сделана по другому набору записей (ADR-0005).
    """
    finished_ok = a.status not in ("running", "error")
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
        "stale": finished_ok and a.input_hash != current_input_hash,
    }


def finish_exhausted_assessments(db: Session, *, event_id: str | None = None) -> int:
    """Закрывает только оценки с истёкшей последней попыткой. Время ожидания в очереди не ограничено."""
    return assessment_crud.expire_assessments(db, event_id, MAX_ATTEMPTS, _EXHAUSTED)


def start_assessment(
    db: Session,
    ctx: OrgContext,
    event: StopEvent,
    refresh_context: Callable[[], OrgContext],
    *,
    if_missing: bool = False,
) -> CauseAssessment:
    """Поставить оценку в очередь и вернуть сохранённую запись.

    Повторный запрос, пока оценка остановки ещё идёт, получает ту же запись.
    При открытии панели if_missing также сохраняет результат уже завершённой попытки.
    Блокировка остановки и уникальный индекс исключают дубликаты задания.
    """
    ctx.require("ai.ask", event.shift.machine.external_id)
    locked_id = lock_scoped_stop(db, event.id, ctx.org.id)
    active = refresh_context()
    if locked_id is None or not active.can("production.read", event.shift.machine.external_id):
        raise not_found("Событие не найдено.")
    active.require("ai.ask", event.shift.machine.external_id)
    finish_exhausted_assessments(db, event_id=locked_id)
    attempts = EventAssessments(db, locked_id)
    # Две открытые панели используют одну оценку, даже если исполнитель успел закончить между запросами.
    existing = assessment_crud.latest_assessments(db, [locked_id]).get(locked_id) if if_missing else attempts.running()
    if existing is not None:
        db.commit()
        log_event(log, logging.INFO, "assessment.reused", assessment_id=existing.id)
        return existing
    inp = assessment_input(event, evidence_for(db, event))
    assessment = _enqueue(attempts, inp, get_settings(), active.user.id)
    db.commit()
    # Только после COMMIT: в журнале нет id задания, которого нет в очереди.
    log_event(log, logging.INFO, "assessment.queued", assessment_id=assessment.id)
    return assessment


def _enqueue(
    attempts: EventAssessments, inp: ai.AssessmentInput, settings: Settings, actor_id: str | None
) -> CauseAssessment:
    return attempts.enqueue(
        provider=settings.ai_provider,
        model=settings.ai_model,
        prompt_version=ai.PROMPT_VERSION,
        input_snapshot={"stop": inp.stop, "records": inp.records},
        input_hash=inp.input_hash(),
        input_record_ids=[rec["record_id"] for rec in inp.records],
        created_by=actor_id,
    )


def enqueue_stream_assessments(
    db: Session,
    ctx: OrgContext,
    source_id: str,
    windows: set[assessment_crud.AssessmentWindow],
    refresh_context: Callable[[], OrgContext],
) -> list[CauseAssessment]:
    """Добавляет первые оценки со свидетельствами в транзакцию доставки внешнего потока."""
    if not windows:
        return []
    settings = get_settings()
    if not settings.stream_auto_assess or not provider.is_configured():
        return []
    machines = ctx.machines_with("ai.ask") & ctx.machines_with("production.read")
    locked = assessment_crud.lock_unassessed_stream_stops(db, ctx.org.id, source_id, windows, machines)
    if not locked:
        return []
    active = refresh_context()
    allowed = active.machines_with("ai.ask") & active.machines_with("production.read")
    events = [e for e in assessment_crud.unassessed_stops_by_id(db, locked) if e.shift.machine.external_id in allowed]
    return _enqueue_with_evidence(db, events, settings, active.user.id)


def _enqueue_with_evidence(
    db: Session, events: list[StopEvent], settings: Settings, actor_id: str | None
) -> list[CauseAssessment]:
    records = evidence_for_events(db, [e.id for e in events])
    return [
        _enqueue(EventAssessments(db, e.id), assessment_input(e, records[e.id]), settings, actor_id)
        for e in events
        if records.get(e.id)
    ]


def enqueue_import_assessments(*, limit: int = IMPORT_BATCH_SIZE) -> int:
    """Ставит в очередь первичный разбор принятых CSV, включая архив до запуска исполнителя.

    Настройка стенда действует для файловых источников. Снимок относится к одной остановке,
    системное задание не приписывается сотруднику и не меняет решение мастера.
    """
    settings = get_settings()
    if limit <= 0 or not settings.import_auto_assess or not provider.is_configured():
        return 0
    with session_factory().begin() as db:
        locked = assessment_crud.lock_unassessed_import_stops(db, limit)
        events = assessment_crud.unassessed_stops_by_id(db, locked)
        queued = _enqueue_with_evidence(db, events, settings, None)
    for assessment in queued:
        log_event(
            log, logging.INFO, "assessment.import_queued", assessment_id=assessment.id, event_id=assessment.event_id
        )
    return len(queued)


@dataclass(frozen=True)
class AssessmentClaim:
    """Выданная исполнителю попытка: итог записывается, только пока lease_token в БД совпадает с token."""

    assessment_id: str
    token: str
    attempt: int
    snapshot: object
    prompt_version: str


def claim_assessment(db: Session) -> AssessmentClaim | None:
    """Выдать исполнителю старейшую готовую оценку очереди и закоммитить аренду попытки.

    FOR UPDATE SKIP LOCKED: параллельные исполнители не получают одну запись и не ждут друг друга.
    Готова оценка без аренды или с истёкшей арендой (исполнитель упал) — так задание восстанавливается
    после падения, пока не исчерпан MAX_ATTEMPTS. Снимок свидетельств сохранён при запросе оценки,
    вызов модели — уже после COMMIT. None — готовых заданий нет.
    """
    now = assessment_crud.database_time(db)  # Все исполнители сверяют срок аренды по часам PostgreSQL.
    assessment = assessment_crud.claimable_assessment(db, MAX_ATTEMPTS, now)
    if assessment is None:
        db.commit()  # В этой транзакции также закрывались исчерпанные попытки.
        return None
    token = new_id()
    assessment.attempts += 1
    assessment.lease_token = token
    assessment.lease_until = now + ASSESSMENT_LEASE
    db.commit()
    log_event(log, logging.INFO, "assessment.claimed", assessment_id=assessment.id, attempt=assessment.attempts)
    return AssessmentClaim(
        assessment.id, token, assessment.attempts, assessment.input_snapshot, assessment.prompt_version
    )


def execute_claim(claim: AssessmentClaim) -> str:
    """Выполнить выданную попытку: вызвать модель без соединения с БД и записать итог как владелец аренды.

    Ответ модели проходит проверку по контракту в ai.run_assessment; любой сбой даёт статус error
    с кодом, а не «тихую» подстановку категории. Исход: done — итог записан; retry — временный отказ
    провайдера, задание вернулось в очередь с выдержкой; lost — аренда уже не наша (оценку прервали
    или передали другому исполнителю), ответ отброшен.
    """
    started = monotonic()
    values = _model_outcome(claim)
    retry = values.get("error_code") in RETRYABLE_CODES and claim.attempt < MAX_ATTEMPTS
    with session_factory().begin() as db:
        changed = assessment_crud.finish_claim(
            db, claim.assessment_id, claim.token, values, RETRY_DELAY * claim.attempt if retry else None
        )
    outcome = ("retry" if retry else "done") if changed else "lost"
    level = logging.WARNING
    if outcome == "done":
        level = logging.ERROR if values["status"] == "error" else logging.INFO
    log_event(
        log,
        level,
        "assessment.attempt",
        assessment_id=claim.assessment_id,
        attempt=claim.attempt,
        outcome=outcome,
        status=values["status"] if outcome == "done" else None,
        duration_ms=round((monotonic() - started) * 1000, 1),
        error_code=values.get("error_code"),
    )
    return outcome


def process_next_assessment() -> str | None:
    """Один шаг исполнителя: закрыть брошенные оценки, взять готовую и выполнить её. None — очередь пуста.

    Сессия закрывается до вызова модели: соединение с PostgreSQL возвращается в пул на всё время ответа.
    """
    with session_factory()() as db:
        interrupted = finish_exhausted_assessments(db)
        claim = claim_assessment(db)
    if interrupted:
        log_event(log, logging.WARNING, "assessment.interrupted", count=interrupted)
    if claim is None:
        return None
    return execute_claim(claim)


def _model_outcome(claim: AssessmentClaim) -> dict:
    """Значения итоговой записи по ответу модели или по её ошибке; к БД не обращается."""
    try:
        # Версия входит в хеш входа. После обновления чужой промпт дал бы результат с ложным происхождением.
        if claim.prompt_version != ai.PROMPT_VERSION:
            raise ModelError(
                "prompt_version_unavailable", "Версия инструкций оценки изменилась. Запустите новую оценку."
            )
        result = ai.run_assessment(ai.AssessmentInput.from_snapshot(claim.snapshot))
        values = {
            "status": result.status,
            "category": result.category,
            "explanation": result.explanation,
            "evidence_ids": result.evidence_ids,
            "conflict": result.conflict,
            "raw_output": result.raw_output,
            "served_model": result.served_model,
            "request_id": result.request_id,
        }
    except ModelError as err:
        values = {
            "status": "error",
            "error_code": err.code,
            "error_message": err.message,
            "raw_output": err.raw_output,
            "request_id": err.request_id,
        }
    except Exception as err:  # noqa: BLE001 - сбой кода анализа становится честной ошибкой оценки
        # Форматтер пишет тип и стек без текста исключения: в нём могут быть свидетельства или SQL.
        log_event(
            log,
            logging.ERROR,
            "assessment.internal_error",
            exc=err,
            assessment_id=claim.assessment_id,
            attempt=claim.attempt,
        )
        values = {
            "status": "error",
            "error_code": "internal_error",
            "error_message": f"Внутренняя ошибка анализа: {type(err).__name__}",
        }
    return values
