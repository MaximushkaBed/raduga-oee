"""Оценка ИИ причины остановки (ADR-0005): запуск, фоновое выполнение, аренда зависших, вид для API.

Модель не вызывается напрямую: запрос и проверка ответа — в app.investigations.ai. Здесь пишутся
только записи оценок; исходные данные не меняются (adr/0003-immutable-source-records.md).
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.timezone import iso
from app.db.models.investigations import CauseAssessment, StopEvent
from app.db.session import session_factory
from app.db.types import utcnow
from app.investigations import ai
from app.investigations.evidence import assessment_input
from app.llm.port import ModelError

# Закрытый список категорий причины остановки (тот же, что ai.CATEGORIES) и подписи для интерфейса.
CATEGORY_TITLES = {
    "failure": "Поломка",
    "changeover": "Переналадка",
    "material_wait": "Ожидание сырья",
    "other": "Иное",
}

# Аренда фонового анализа: дольше этого запись в статусе running считается потерянной
# (процесс перезапущен или вызов модели завис), см. review.md, п. 3.
ASSESSMENT_LEASE = timedelta(minutes=5)


def latest_assessment(db: Session, event: StopEvent) -> CauseAssessment | None:
    """Последняя по времени запуска оценка ИИ (в том числе ещё идущая или с ошибкой)."""
    return db.scalar(
        select(CauseAssessment)
        .where(CauseAssessment.event_id == event.id)
        .order_by(CauseAssessment.created_at.desc())
        .limit(1)
    )


def assessment_dict(db: Session, a: CauseAssessment | None, event: StopEvent) -> dict | None:
    """Оценка ИИ для ответа API: вывод модели, происхождение (провайдер, модели, версия промпта) и ошибка.

    stale=True — свидетельства изменились после анализа: оценка остаётся в истории, но мастер видит,
    что она сделана по другому набору записей (ADR-0005).
    """
    if a is None:
        return None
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
        "stale": finished_ok and a.input_hash != assessment_input(db, event).input_hash(),
    }


def interrupt_stale_assessments(db: Session, older_than: timedelta | None = ASSESSMENT_LEASE) -> int:
    """Помечает ошибкой interrupted оценки, зависшие в статусе running; возвращает их число.

    Анализ выполняется в фоне процесса API и теряется при перезапуске. Без этой отметки запись вечно
    оставалась бы running, а повторный запуск возвращал бы её же. older_than=None — все running
    (вызывается при старте сервера: анализы прошлого процесса уже не продолжатся).
    """
    query = select(CauseAssessment).where(CauseAssessment.status == "running")
    if older_than is not None:
        query = query.where(CauseAssessment.created_at < utcnow() - older_than)
    interrupted = 0
    for a in db.scalars(query):
        a.status = "error"
        a.error_code = "interrupted"
        a.error_message = "Анализ прерван (перезапуск сервера или превышено время ожидания). Запустите повторно."
        a.finished_at = utcnow()
        interrupted += 1
    if interrupted:
        db.commit()
    return interrupted


def start_assessment(db: Session, ctx: OrgContext, e: StopEvent) -> CauseAssessment:
    """Создаёт запись оценки в статусе running; сам вызов модели — execute_assessment в фоне.

    Требует ai.ask на станок (иначе 403). Если по событию уже идёт анализ, возвращается он же:
    повторное нажатие не порождает второй платный вызов. В записи фиксируются провайдер, модель,
    версия промпта, хеш входа и список переданных record_id.
    """
    ctx.require("ai.ask", e.shift.machine.external_id)
    interrupt_stale_assessments(db)
    running = db.scalar(
        select(CauseAssessment).where(CauseAssessment.event_id == e.id, CauseAssessment.status == "running")
    )
    if running is not None:
        return running
    inp = assessment_input(db, e)
    settings = get_settings()
    assessment = CauseAssessment(
        event_id=e.id,
        status="running",
        provider=settings.ai_provider,
        model=settings.ai_model,
        prompt_version=ai.PROMPT_VERSION,
        input_hash=inp.input_hash(),
        input_record_ids=[rec["record_id"] for rec in inp.records],
        created_by=ctx.user.id,
    )
    db.add(assessment)
    db.commit()
    return assessment


def execute_assessment(assessment_id: str) -> None:
    """Выполняет анализ в фоне (BackgroundTasks) и сохраняет результат или ошибку в ту же запись.

    Работает в собственной сессии БД: сессия запроса к этому моменту уже закрыта. Ответ модели
    проходит проверку по контракту в ai.run_assessment; любой сбой даёт статус error с кодом,
    а не «тихую» подстановку категории.
    """
    db = session_factory()()
    try:
        assessment = db.get(CauseAssessment, assessment_id)
        if assessment is None or assessment.status != "running":
            return  # уже помечена прерванной или выполнена — повторно не вызываем модель
        event = db.get(StopEvent, assessment.event_id)
        inp = assessment_input(db, event)
        if inp.input_hash() != assessment.input_hash:
            # Свидетельства изменились между запросом и выполнением: фиксируем то, что реально ушло в модель.
            assessment.input_hash = inp.input_hash()
            assessment.input_record_ids = [rec["record_id"] for rec in inp.records]
        try:
            res = ai.run_assessment(inp)
            assessment.status = res.status
            assessment.category = res.category
            assessment.explanation = res.explanation
            assessment.evidence_ids = res.evidence_ids
            assessment.conflict = res.conflict
            assessment.raw_output = res.raw_output
            assessment.served_model = res.served_model
            assessment.request_id = res.request_id
        except ModelError as err:
            assessment.status = "error"
            assessment.error_code = err.code
            assessment.error_message = err.message
            assessment.raw_output = err.raw_output
            assessment.request_id = err.request_id
        except Exception as err:  # noqa: BLE001 - любая иная ошибка фиксируется как ошибка анализа
            assessment.status = "error"
            assessment.error_code = "internal_error"
            assessment.error_message = f"Внутренняя ошибка анализа: {type(err).__name__}"
        assessment.finished_at = utcnow()
        db.commit()
    finally:
        db.close()
