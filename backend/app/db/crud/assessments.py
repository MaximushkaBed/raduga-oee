"""Оценки остановок в PostgreSQL. Исполнитель получает задания в пределах своей аренды."""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import Select, func, or_, select, update
from sqlalchemy.orm import InstrumentedAttribute, Session, defer

from app.db.models.investigations import CauseAssessment
from app.db.models.shifts import StopEvent


def _latest_id(event_id: str | InstrumentedAttribute[str]) -> Select[tuple[str]]:
    return (
        select(CauseAssessment.id)
        .where(CauseAssessment.event_id == event_id)
        .order_by(CauseAssessment.created_at.desc(), CauseAssessment.id.desc())
        .limit(1)
    )


def latest_assessments(db: Session, event_ids: Collection[str]) -> dict[str, CauseAssessment]:
    """Последняя начатая оценка каждой доступной остановки, в том числе идущая или с ошибкой."""
    if not event_ids:
        return {}
    latest_id = _latest_id(StopEvent.id).correlate(StopEvent).scalar_subquery()
    rows = db.scalars(
        select(CauseAssessment)
        .select_from(StopEvent)
        .join(CauseAssessment, CauseAssessment.id == latest_id)
        .where(StopEvent.id.in_(event_ids))
        .options(defer(CauseAssessment.input_snapshot), defer(CauseAssessment.raw_output))
    )
    return {row.event_id: row for row in rows}


@dataclass(frozen=True, slots=True)
class EventAssessments:
    """Запуск и история анализа одной остановки в транзакции вызывающей команды."""

    db: Session
    event_id: str

    def _rows(self) -> Select[tuple[CauseAssessment]]:
        return select(CauseAssessment).where(CauseAssessment.event_id == self.event_id)

    def running(self) -> CauseAssessment | None:
        """Незавершённое задание, которое повторный запрос может использовать вновь."""
        return self.db.scalar(self._rows().where(CauseAssessment.status == "running"))

    def decision_reference(self, assessment_id: str | None = None) -> str | None:
        """Допустимая оценка этой остановки. Без явного выбора учитывается только последняя попытка."""
        if assessment_id is None:
            chosen = _latest_id(self.event_id).correlate(None).scalar_subquery()
            accepted = CauseAssessment.status.not_in(("running", "error"))
        else:
            chosen = assessment_id
            accepted = CauseAssessment.status.in_(("proposed", "needs_clarification", "insufficient_evidence"))
        return self.db.scalar(
            self._rows()
            .with_only_columns(CauseAssessment.id)
            .where(
                CauseAssessment.id == chosen,
                accepted,
            )
        )

    def history(self) -> Sequence[CauseAssessment]:
        """Оценки по времени запуска. При совпадении времени последнюю определяет идентификатор."""
        return self.db.scalars(
            self._rows()
            .order_by(CauseAssessment.created_at, CauseAssessment.id)
            .options(defer(CauseAssessment.input_snapshot), defer(CauseAssessment.raw_output))
        ).all()

    def finished_count(self) -> int:
        """Число результатов для SSE, включая ошибки исполнителя."""
        count = (
            self._rows().where(CauseAssessment.status != "running").with_only_columns(func.count(CauseAssessment.id))
        )
        return self.db.execute(count).scalar_one()

    def enqueue(
        self,
        *,
        provider: str,
        model: str,
        prompt_version: str,
        input_snapshot: dict,
        input_hash: str,
        input_record_ids: list[str],
        created_by: str,
    ) -> CauseAssessment:
        """Ставит оценку в очередь вместе со снимком входных данных."""
        row = CauseAssessment(
            event_id=self.event_id,
            status="running",
            provider=provider,
            model=model,
            prompt_version=prompt_version,
            input_snapshot=input_snapshot,
            input_hash=input_hash,
            input_record_ids=input_record_ids,
            created_by=created_by,
            created_at=func.clock_timestamp(),
        )
        self.db.add(row)
        return row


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
        .order_by(CauseAssessment.created_at, CauseAssessment.id)
        .limit(1)
        .with_for_update(skip_locked=True)
    )


def expire_assessments(db: Session, event_id: str | None, max_attempts: int, message: str) -> int:
    """Закрывает исчерпанные оценки только после истечения последней аренды."""
    now = func.statement_timestamp()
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
