"""Остановки, решения и оценки в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Collection, Sequence
from datetime import date, datetime, timedelta

from sqlalchemy import Date, Select, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models.equipment import Machine
from app.db.models.investigations import CauseAssessment, MasterDecision, MasterNote
from app.db.models.shifts import ControllerMessage, Shift, StopEvent


def decision_id_by_request(db: Session, event_id: str, author_id: str, idempotency_key: str) -> str | None:
    """Ищет идентификатор решения по остановке, автору и ключу повтора команды."""
    return db.scalar(
        select(MasterDecision.id).where(
            MasterDecision.event_id == event_id,
            MasterDecision.author_user_id == author_id,
            MasterDecision.idempotency_key == idempotency_key,
        )
    )


def running_assessment(db: Session, event_id: str) -> CauseAssessment | None:
    """Ищет незавершённую оценку, чтобы повторный запрос вернул её же."""
    return db.scalar(
        select(CauseAssessment).where(CauseAssessment.event_id == event_id, CauseAssessment.status == "running")
    )


def database_time(db: Session) -> datetime:
    """Текущее время PostgreSQL для согласованной проверки аренд."""
    return db.scalar(select(func.now()))


def claimable_assessment(db: Session, max_attempts: int, now: datetime) -> CauseAssessment | None:
    """Захватывает доступную попытку под блокировкой, пропуская занятые оценки."""
    return db.scalar(
        select(CauseAssessment)
        .where(
            CauseAssessment.status == "running",
            CauseAssessment.attempts < max_attempts,
            or_(CauseAssessment.lease_until.is_(None), CauseAssessment.lease_until <= now),
        )
        .order_by(CauseAssessment.created_at)
        .limit(1)
        .with_for_update(skip_locked=True)
    )


def lock_scoped_stop(db: Session, event_id: str, org_id: str) -> str | None:
    """Блокирует остановку в организации до конца транзакции решения мастера или предложения сотрудника."""
    return db.scalar(
        select(StopEvent.id).where(StopEvent.id == event_id, StopEvent.organization_id == org_id).with_for_update()
    )


def decision_by_request(db: Session, event_id: str, author_id: str, idempotency_key: str) -> MasterDecision | None:
    """Ищет решение этой остановки по автору и ключу повтора."""
    return db.scalar(
        select(MasterDecision).where(
            MasterDecision.event_id == event_id,
            MasterDecision.author_user_id == author_id,
            MasterDecision.idempotency_key == idempotency_key,
        )
    )


def completed_assessment_id(db: Session, event_id: str, assessment_id: str) -> str | None:
    """Ищет принятую оценку в пределах остановки для ссылки мастера."""
    return db.scalar(
        select(CauseAssessment.id).where(
            CauseAssessment.event_id == event_id,
            CauseAssessment.id == assessment_id,
            CauseAssessment.status.in_(("proposed", "needs_clarification", "insufficient_evidence")),
        )
    )


def decision_history(db: Session, event_id: str) -> Sequence[MasterDecision]:
    """Все ревизии решения указанной остановки по возрастанию версии."""
    return db.scalars(
        select(MasterDecision).where(MasterDecision.event_id == event_id).order_by(MasterDecision.revision)
    ).all()


def assessment_history(db: Session, event_id: str) -> Sequence[CauseAssessment]:
    """История оценок остановки с устойчивым порядком при одинаковой дате создания."""
    return db.scalars(
        select(CauseAssessment)
        .where(CauseAssessment.event_id == event_id)
        .order_by(CauseAssessment.created_at, CauseAssessment.id)
    ).all()


def messages_in_interval(db: Session, shift_id: str, start: datetime, end: datetime) -> Sequence[ControllerMessage]:
    """Сообщения смены в полуоткрытом интервале свидетельств."""
    return db.scalars(
        select(ControllerMessage)
        .where(ControllerMessage.shift_id == shift_id, ControllerMessage.time >= start, ControllerMessage.time < end)
        .order_by(ControllerMessage.time, ControllerMessage.record_id)
    ).all()


def get_master_note(db: Session, identifier: str) -> MasterNote | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(MasterNote, identifier)


def latest_note(db: Session, shift_id: str, record_id: str) -> MasterNote | None:
    """Последняя версия заметки по исходному идентификатору в этой смене."""
    return db.scalar(
        select(MasterNote)
        .where(MasterNote.shift_id == shift_id, MasterNote.record_id == record_id)
        .order_by(MasterNote.revision.desc())
        .limit(1)
    )


def latest_decisions(db: Session, shift_ids: Collection[str]) -> list[tuple[StopEvent, MasterDecision | None]]:
    """Все остановки указанных смен с действующим решением (наибольший revision) или None, если решения нет.

    Один SELECT к stop_events и master_decisions на весь набор, порядок — по смене и началу остановки.
    Пустой набор смен не обращается к БД.
    """
    if not shift_ids:
        return []
    latest_id = (
        select(MasterDecision.id)
        .where(MasterDecision.event_id == StopEvent.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )
    rows = db.execute(
        select(StopEvent, MasterDecision)
        .outerjoin(MasterDecision, MasterDecision.id == latest_id)
        .where(StopEvent.shift_id.in_(list(shift_ids)))
        .order_by(StopEvent.shift_id, StopEvent.start)
    )
    return [(stop, decision) for stop, decision in rows]


def current_decision(db: Session, event: StopEvent) -> MasterDecision | None:
    """Действующее решение мастера — версия с наибольшим revision; None — решения нет."""
    return db.scalar(
        select(MasterDecision)
        .where(MasterDecision.event_id == event.id)
        .order_by(MasterDecision.revision.desc())
        .limit(1)
    )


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


def notes_in_interval(db: Session, shift_id: str, start: datetime, end: datetime) -> Sequence[MasterNote]:
    """Последние версии заметок, пересекающих полуоткрытый интервал смены."""
    # Заметка версионируется (ADR-0006): в свидетельства идёт только её последняя версия.
    latest_rev = (
        select(MasterNote.record_id, func.max(MasterNote.revision).label("rev"))
        .where(MasterNote.shift_id == shift_id)
        .group_by(MasterNote.record_id)
        .subquery()
    )
    return db.scalars(
        select(MasterNote)
        .join(latest_rev, (MasterNote.record_id == latest_rev.c.record_id) & (MasterNote.revision == latest_rev.c.rev))
        .where(MasterNote.shift_id == shift_id, MasterNote.start < end, MasterNote.end > start)
        .order_by(MasterNote.start, MasterNote.record_id)
    ).all()


def queue_query(
    org_id: str, source_id: str, allowed: set[str], shift_id: str | None, day: date | None, timezone: str
) -> Select[tuple[StopEvent]]:
    """Общая область очереди остановок и счётчика её изменений по производственной дате."""
    query = (
        select(StopEvent)
        .join(StopEvent.shift)
        .join(Shift.machine)
        .where(StopEvent.organization_id == org_id, StopEvent.source_id == source_id, Machine.external_id.in_(allowed))
    )
    if day is not None:
        # Ночная смена целиком относится к дню её начала, как в сводке руководителя.
        shift_day = func.timezone(timezone, Shift.start).cast(Date)
        query = query.where(shift_day == day)
    if shift_id:
        query = query.where(StopEvent.shift_id == shift_id)
    return query


def queue_stops(db: Session, query: Select[tuple[StopEvent]]) -> Sequence[StopEvent]:
    """Доступные остановки из общей области очереди в хронологическом порядке."""
    return db.scalars(query.order_by(StopEvent.start)).all()


def expire_assessments(db: Session, event_id: str | None, max_attempts: int, message: str) -> int:
    """Закрывает исчерпанные оценки только после истечения последней аренды."""
    now = func.now()
    statement = update(CauseAssessment).where(
        CauseAssessment.status == "running",
        CauseAssessment.attempts >= max_attempts,
        CauseAssessment.lease_until <= now,
    )
    if event_id is not None:
        statement = statement.where(CauseAssessment.event_id == event_id)
    changed = db.execute(
        statement.values(
            status="error",
            error_code="interrupted",
            error_message=message,
            finished_at=now,
            lease_token=None,
            lease_until=None,
        )
    ).rowcount
    return changed


def finish_claim(db: Session, assessment_id: str, token: str, values: dict, retry_after: timedelta | None) -> int:
    """Записывает исход только для действующей аренды. Ноль строк означает потерю права записи."""
    now = func.now()
    mine = (
        CauseAssessment.id == assessment_id,
        CauseAssessment.status == "running",
        CauseAssessment.lease_token == token,
        CauseAssessment.lease_until > now,
    )
    if retry_after is not None:
        statement = update(CauseAssessment).values(lease_token=None, lease_until=now + retry_after)
    else:
        statement = update(CauseAssessment).values(
            **values,
            finished_at=now,
            lease_token=None,
            lease_until=None,
        )
    return db.execute(statement.where(*mine)).rowcount


def create_cause_assessment(
    db: Session,
    *,
    event_id: str,
    status: str,
    provider: str,
    model: str,
    prompt_version: str,
    input_snapshot: dict | None,
    input_hash: str,
    input_record_ids: list,
    created_by: str | None,
) -> CauseAssessment:
    """Ставит оценку в очередь вместе со снимком входных данных."""
    row = CauseAssessment(
        event_id=event_id,
        status=status,
        provider=provider,
        model=model,
        prompt_version=prompt_version,
        input_snapshot=input_snapshot,
        input_hash=input_hash,
        input_record_ids=input_record_ids,
        created_by=created_by,
    )
    db.add(row)
    return row


def create_master_decision(
    db: Session,
    *,
    event_id: str,
    revision: int,
    category: str,
    comment: str | None,
    based_on_assessment_id: str | None,
    evidence_hash: str | None,
    author_user_id: str,
    idempotency_key: str | None,
) -> MasterDecision:
    """Добавляет новую ревизию решения со ссылкой на основания."""
    row = MasterDecision(
        event_id=event_id,
        revision=revision,
        category=category,
        comment=comment,
        based_on_assessment_id=based_on_assessment_id,
        evidence_hash=evidence_hash,
        author_user_id=author_user_id,
        idempotency_key=idempotency_key,
    )
    db.add(row)
    return row


def create_master_note(
    db: Session,
    *,
    shift_id: str,
    record_id: str,
    revision: int = 1,
    start: datetime,
    end: datetime,
    comment: str,
    origin: str,
    author_user_id: str | None = None,
) -> MasterNote:
    """Записывает новую версию заметки с происхождением и авторством."""
    row = MasterNote(
        shift_id=shift_id,
        record_id=record_id,
        revision=revision,
        start=start,
        end=end,
        comment=comment,
        origin=origin,
        author_user_id=author_user_id,
    )
    db.add(row)
    return row


def append_user_note_revision(
    db: Session, previous: MasterNote, author_id: str, start: datetime, end: datetime, comment: str
) -> MasterNote | None:
    """Добавляет ровно следующую ревизию. None означает, что эта версия уже сохранена другим запросом."""
    statement = insert(MasterNote).values(
        shift_id=previous.shift_id,
        record_id=previous.record_id,
        revision=previous.revision + 1,
        start=start,
        end=end,
        comment=comment,
        origin="user",
        author_user_id=author_id,
    )
    return db.scalar(
        statement.on_conflict_do_nothing(
            index_elements=[MasterNote.shift_id, MasterNote.record_id, MasterNote.revision]
        ).returning(MasterNote)
    )
