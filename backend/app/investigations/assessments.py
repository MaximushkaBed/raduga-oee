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
from dataclasses import dataclass
from datetime import timedelta
from time import monotonic

from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.timezone import iso
from app.db.base import new_id
from app.db.models.investigations import CauseAssessment
from app.db.models.shifts import StopEvent
from app.db.session import session_factory
from app.investigations import ai
from app.investigations.evidence import assessment_input, evidence_for
from app.investigations.policy import CATEGORY_TITLES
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
# Отказы, после которых повтор имеет смысл. Остальные коды (нет ключа, отказ модели, неверный ответ)
# повтор не исправит — они сразу становятся итогом.
RETRYABLE_CODES = frozenset({"connection_error", "rate_limited", "provider_error"})

_EXHAUSTED = f"Анализ прерван: исполнитель не завершил его за {MAX_ATTEMPTS} попытки. Запустите повторно."


def latest_assessment(db: Session, event: StopEvent) -> CauseAssessment | None:
    """Последняя по времени запуска оценка ИИ (в том числе ещё идущая или с ошибкой)."""
    return db.scalar(
        select(CauseAssessment)
        .where(CauseAssessment.event_id == event.id)
        .order_by(CauseAssessment.created_at.desc(), CauseAssessment.id.desc())
        .limit(1)
    )


def finished_assessment_count(db: Session, event_id: str) -> int:
    """Версия результатов остановки: каждое завершение добавляет один итог, включая отказ модели."""
    return db.scalar(
        select(func.count())
        .select_from(CauseAssessment)
        .where(CauseAssessment.event_id == event_id, CauseAssessment.status != "running")
    )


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
    now = func.now()
    statement = update(CauseAssessment).where(
        CauseAssessment.status == "running",
        CauseAssessment.attempts >= MAX_ATTEMPTS,
        CauseAssessment.lease_until <= now,
    )
    if event_id is not None:
        statement = statement.where(CauseAssessment.event_id == event_id)
    changed = db.execute(
        statement.values(
            status="error",
            error_code="interrupted",
            error_message=_EXHAUSTED,
            finished_at=now,
            lease_token=None,
            lease_until=None,
        )
    ).rowcount
    return changed


def start_assessment(db: Session, ctx: OrgContext, event: StopEvent) -> CauseAssessment:
    """Поставить оценку в очередь и вернуть сохранённую запись.

    Повторный запрос, пока оценка остановки ещё идёт, получает ту же запись.
    Блокировка остановки и уникальный индекс исключают дубликаты задания.
    """
    ctx.require("ai.ask", event.shift.machine.external_id)
    finish_exhausted_assessments(db, event_id=event.id)
    # Сериализуем проверку и вставку даже при первом анализе, когда строки оценки ещё нет.
    db.refresh(event, with_for_update={"of": StopEvent})
    running = db.scalar(
        select(CauseAssessment).where(CauseAssessment.event_id == event.id, CauseAssessment.status == "running")
    )
    if running is not None:
        # request_id подставляет форматтер: так ответ 202 связывается с уже существующим заданием
        log_event(log, logging.INFO, "assessment.reused", assessment_id=running.id)
        return running
    inp = assessment_input(event, evidence_for(db, event))
    settings = get_settings()
    assessment = CauseAssessment(
        event_id=event.id,
        status="running",
        provider=settings.ai_provider,
        model=settings.ai_model,
        prompt_version=ai.PROMPT_VERSION,
        input_snapshot={"stop": inp.stop, "records": inp.records},
        input_hash=inp.input_hash(),
        input_record_ids=[rec["record_id"] for rec in inp.records],
        created_by=ctx.user.id,
    )
    db.add(assessment)
    db.commit()
    # Только после COMMIT: в журнале нет id задания, которого нет в очереди.
    log_event(log, logging.INFO, "assessment.queued", assessment_id=assessment.id)
    return assessment


@dataclass(frozen=True)
class AssessmentClaim:
    """Выданная исполнителю попытка: итог записывается, только пока lease_token в БД совпадает с token."""

    assessment_id: str
    token: str
    attempt: int
    input: ai.AssessmentInput
    prompt_version: str


def claim_assessment(db: Session) -> AssessmentClaim | None:
    """Выдать исполнителю старейшую готовую оценку очереди и закоммитить аренду попытки.

    FOR UPDATE SKIP LOCKED: параллельные исполнители не получают одну запись и не ждут друг друга.
    Готова оценка без аренды или с истёкшей арендой (исполнитель упал) — так задание восстанавливается
    после падения, пока не исчерпан MAX_ATTEMPTS. Снимок свидетельств сохранён при запросе оценки,
    вызов модели — уже после COMMIT. None — готовых заданий нет.
    """
    now = db.scalar(select(func.now()))  # Все исполнители сверяют срок аренды по часам PostgreSQL.
    assessment = db.scalar(
        select(CauseAssessment)
        .where(
            CauseAssessment.status == "running",
            CauseAssessment.attempts < MAX_ATTEMPTS,
            or_(CauseAssessment.lease_until.is_(None), CauseAssessment.lease_until <= now),
        )
        .order_by(CauseAssessment.created_at)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if assessment is None:
        db.commit()  # В этой транзакции также закрывались исчерпанные попытки.
        return None
    snapshot = assessment.input_snapshot
    inp = ai.AssessmentInput(stop=snapshot["stop"], records=snapshot["records"])
    token = new_id()
    assessment.attempts += 1
    assessment.lease_token = token
    assessment.lease_until = now + ASSESSMENT_LEASE
    db.commit()
    log_event(log, logging.INFO, "assessment.claimed", assessment_id=assessment.id, attempt=assessment.attempts)
    return AssessmentClaim(assessment.id, token, assessment.attempts, inp, assessment.prompt_version)


def execute_claim(claim: AssessmentClaim) -> str:
    """Выполнить выданную попытку: вызвать модель без соединения с БД и записать итог как владелец аренды.

    Ответ модели проходит проверку по контракту в ai.run_assessment; любой сбой даёт статус error
    с кодом, а не «тихую» подстановку категории. Исход: done — итог записан; retry — временный отказ
    провайдера, задание вернулось в очередь с выдержкой; lost — аренда уже не наша (оценку прервали
    или передали другому исполнителю), ответ отброшен.
    """
    started = monotonic()
    values = _model_outcome(claim)
    now = func.now()
    mine = (
        CauseAssessment.id == claim.assessment_id,
        CauseAssessment.status == "running",
        CauseAssessment.lease_token == claim.token,
        CauseAssessment.lease_until > now,
    )
    retry = values.get("error_code") in RETRYABLE_CODES and claim.attempt < MAX_ATTEMPTS
    with session_factory().begin() as db:
        if retry:
            statement = update(CauseAssessment).values(lease_token=None, lease_until=now + RETRY_DELAY * claim.attempt)
        else:
            statement = update(CauseAssessment).values(
                **values,
                finished_at=now,
                lease_token=None,
                lease_until=None,
            )
        changed = db.execute(statement.where(*mine)).rowcount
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
        if interrupted:
            log_event(log, logging.WARNING, "assessment.interrupted", count=interrupted)
        claim = claim_assessment(db)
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
        result = ai.run_assessment(claim.input)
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
