"""Остановки, свидетельства мастера, оценки причин и версии решений."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, new_id
from app.db.types import UTCDateTime, utcnow

if TYPE_CHECKING:
    from app.db.models.accounts import User
    from app.db.models.shifts import Shift


class MasterNote(Base):
    """Запись мастера об интервале смены — второй тип свидетельств; импортированная или добавленная в системе.

    Версионируется: правка — новая строка с тем же record_id и revision + 1, прежняя остаётся.
    """

    __tablename__ = "master_notes"
    __table_args__ = (
        UniqueConstraint("shift_id", "record_id", "revision"),
        CheckConstraint('"end" > start AND revision > 0', name="ck_master_notes_window"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))  # общий для всех версий одной заметки
    revision: Mapped[int] = mapped_column(Integer, default=1)
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    comment: Mapped[str] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(String(16), default="import")  # import / user
    author_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))  # None у импортированных
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class StopEvent(Base):
    """Остановка для разбора: закрытый интервал STOP; создаётся, только когда конец STOP известен."""

    __tablename__ = "stop_events"
    __table_args__ = (
        UniqueConstraint("shift_id", "state_record_id"),
        ForeignKeyConstraint(
            ["organization_id", "source_id", "shift_id"],
            ["shifts.organization_id", "shifts.source_id", "shifts.id"],
            name="fk_stop_events_shifts_scope",
        ),
        # Остановка выводится из наблюдения STOP той же смены. Проверка отложена до COMMIT:
        # импорт одной пачки вправе вставить остановку раньше наблюдения в той же транзакции.
        ForeignKeyConstraint(
            ["shift_id", "state_record_id"],
            ["state_observations.shift_id", "state_observations.record_id"],
            name="fk_stop_events_state_record",
            deferrable=True,
            initially="DEFERRED",
        ),
        CheckConstraint('"end" > start', name="ck_stop_events_window"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    state_record_id: Mapped[str] = mapped_column(String(64))  # record_id исходного состояния STOP
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    # foreign_keys: к shifts ведут простой FK и fk_stop_events_shifts_scope; соединяем по простому shift_id
    shift: Mapped[Shift] = relationship(lazy="joined", foreign_keys=[shift_id])


class CauseAssessment(Base):
    """Оценка причины остановки моделью: каждая попытка — отдельная запись, прежние не переписываются.

    Хранит вывод модели и его происхождение (провайдер, модель, версия промпта, хеш входа, переданные записи),
    чтобы было видно, на чём основана подсказка и устарела ли она.
    """

    __tablename__ = "cause_assessments"
    __table_args__ = (
        Index("ix_cause_assessments_event_created", "event_id", "created_at"),
        # цель ссылки решения мастера: оценка должна относиться к той же остановке
        UniqueConstraint("event_id", "id", name="uq_cause_assessments_event_id_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    event_id: Mapped[str] = mapped_column(ForeignKey("stop_events.id"))
    status: Mapped[str] = mapped_column(
        String(32)
    )  # running / proposed / needs_clarification / insufficient_evidence / error
    category: Mapped[str | None] = mapped_column(String(32))  # None — модель не выбрала категорию
    explanation: Mapped[str | None] = mapped_column(Text)
    evidence_ids: Mapped[list] = mapped_column(JSON, default=list)  # record_id, на которые сослалась модель
    conflict: Mapped[bool | None] = mapped_column(Boolean)  # записи противоречат друг другу
    provider: Mapped[str] = mapped_column(String(32))
    model: Mapped[str] = mapped_column(String(64))  # запрошенная модель
    served_model: Mapped[str | None] = mapped_column(String(64))  # фактически ответившая (с учётом резерва)
    prompt_version: Mapped[str] = mapped_column(String(32))
    input_hash: Mapped[str] = mapped_column(String(64))  # хеш отправленного входа: иной у текущего — оценка устарела
    input_record_ids: Mapped[list] = mapped_column(JSON, default=list)  # какие записи ушли модели
    raw_output: Mapped[str | None] = mapped_column(Text)  # сырой ответ модели — для разбора ошибок
    error_code: Mapped[str | None] = mapped_column(String(64))
    error_message: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(String(128))  # id запроса у провайдера
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class MasterDecision(Base):
    """Решение мастера о причине остановки; каждая запись — версия, действует наибольший revision.

    Уникальность (event_id, revision) страхует оптимистическую блокировку от гонки, а
    (event_id, author_user_id, idempotency_key) делает повтор запроса безопасным.
    """

    __tablename__ = "master_decisions"
    __table_args__ = (
        UniqueConstraint("event_id", "revision"),
        UniqueConstraint("event_id", "author_user_id", "idempotency_key"),
        # based_on_assessment_id = NULL (мастер решил без оценки ИИ): составной FK не проверяется
        ForeignKeyConstraint(
            ["event_id", "based_on_assessment_id"],
            ["cause_assessments.event_id", "cause_assessments.id"],
            name="fk_master_decisions_cause_assessments_scope",
        ),
        CheckConstraint(
            "revision > 0 AND category IN ('failure','changeover','material_wait','other')",
            name="ck_master_decisions_verdict",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    event_id: Mapped[str] = mapped_column(ForeignKey("stop_events.id"))
    revision: Mapped[int] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(String(32))
    comment: Mapped[str | None] = mapped_column(Text)
    # оценка ИИ, которую мастер видел при решении: видно, где человек не согласился с моделью
    based_on_assessment_id: Mapped[str | None] = mapped_column(ForeignKey("cause_assessments.id"))
    evidence_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)  # свидетельства на момент решения
    author_user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    idempotency_key: Mapped[str | None] = mapped_column(String(128))  # заголовок Idempotency-Key запроса
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    author: Mapped[User] = relationship(lazy="joined")
