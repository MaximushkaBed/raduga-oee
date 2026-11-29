"""Оценка ИИ причины остановки (ADR-0005): запуск, фоновое выполнение, аренда зависших, вид для API.

Модель не вызывается напрямую: запрос и проверка ответа — в app.investigations.ai. Здесь пишутся
только записи оценок; исходные данные не меняются (adr/0003-immutable-source-records.md).
"""

from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select, update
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


def interrupt_stale_assessments(
    db: Session, *, event_id: str | None = None, older_than: timedelta | None = ASSESSMENT_LEASE
) -> int:
    """Прервать зависшие оценки одной остановки. При запуске сервера восстанавливаются все остановки."""
    statement = update(CauseAssessment).where(CauseAssessment.status == "running")
    if event_id is not None:
        statement = statement.where(CauseAssessment.event_id == event_id)
    if older_than is not None:
        statement = statement.where(CauseAssessment.created_at < utcnow() - older_than)
    ids = db.scalars(
        statement.values(
            status="error",
            error_code="interrupted",
            finished_at=utcnow(),
            error_message="Анализ прерван (перезапуск сервера или превышено время ожидания). Запустите повторно.",
        ).returning(CauseAssessment.id)
    ).all()
    if ids:
        db.commit()
    return len(ids)


def start_assessment(db: Session, ctx: OrgContext, event: StopEvent) -> tuple[CauseAssessment, bool]:
    """Вернуть оценку и признак создания. Только создавший её запрос ставит фоновую задачу."""
    ctx.require("ai.ask", event.shift.machine.external_id)
    interrupt_stale_assessments(db, event_id=event.id)
    # Сериализуем проверку и вставку даже при первом анализе, когда строки оценки ещё нет.
    db.refresh(event, with_for_update={"of": StopEvent})
    running = db.scalar(
        select(CauseAssessment).where(CauseAssessment.event_id == event.id, CauseAssessment.status == "running")
    )
    if running is not None:
        return running, False
    inp = assessment_input(db, event)
    settings = get_settings()
    assessment = CauseAssessment(
        event_id=event.id,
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
    return assessment, True


def execute_assessment(assessment_id: str) -> None:
    """Выполняет анализ в фоне (BackgroundTasks) и сохраняет результат или ошибку в ту же запись.

    Читает свидетельства и записывает результат в отдельных транзакциях. Ответ модели
    проходит проверку по контракту в ai.run_assessment; любой сбой даёт статус error с кодом,
    а не «тихую» подстановку категории.
    """
    with session_factory()() as db:
        assessment = db.get(CauseAssessment, assessment_id)
        if assessment is None or assessment.status != "running":
            return
        event = db.get(StopEvent, assessment.event_id)
        inp = assessment_input(db, event)

    # Сетевой вызов может длиться десятки секунд. В это время соединение с PostgreSQL свободно.
    try:
        result = ai.run_assessment(inp)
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
    except Exception as err:
        values = {
            "status": "error",
            "error_code": "internal_error",
            "error_message": f"Внутренняя ошибка анализа: {type(err).__name__}",
        }

    with session_factory().begin() as db:
        # За время вызова оценка могла истечь. Поздний ответ не возвращает её в работу.
        db.execute(
            update(CauseAssessment)
            .where(
                CauseAssessment.id == assessment_id,
                CauseAssessment.status == "running",
            )
            .values(
                **values,
                input_hash=inp.input_hash(),
                input_record_ids=[r["record_id"] for r in inp.records],
                finished_at=utcnow(),
            )
        )
