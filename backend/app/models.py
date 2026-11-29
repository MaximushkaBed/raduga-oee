"""Доменная модель. Все производственные таблицы привязаны к organization_id и source_id."""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, UTCDateTime, utcnow


def new_id() -> str:
    return str(uuid.uuid4())


# ---------------------------------------------------------------- доступ


class User(Base):
    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    username: Mapped[str] = mapped_column(String(64), unique=True)
    display_name: Mapped[str] = mapped_column(String(128))
    email: Mapped[str | None] = mapped_column(String(256))
    password_hash: Mapped[str] = mapped_column(String(256))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Organization(Base):
    __tablename__ = "organizations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(64), unique=True)
    title: Mapped[str] = mapped_column(String(128))


class Area(Base):
    __tablename__ = "areas"
    __table_args__ = (UniqueConstraint("organization_id", "slug"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))


class Machine(Base):
    __tablename__ = "machines"
    __table_args__ = (UniqueConstraint("organization_id", "external_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    area_id: Mapped[str] = mapped_column(ForeignKey("areas.id"))
    external_id: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (UniqueConstraint("user_id", "organization_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    status: Mapped[str] = mapped_column(String(16), default="active")  # active / disabled
    revision: Mapped[int] = mapped_column(
        Integer, default=0, server_default="0"
    )  # версия назначений для expected_revision
    created_at: Mapped[datetime | None] = mapped_column(UTCDateTime, default=utcnow, nullable=True)
    assignments: Mapped[list[RoleAssignment]] = relationship(
        back_populates="membership", lazy="selectin", cascade="all, delete-orphan"
    )


class RoleAssignment(Base):
    __tablename__ = "role_assignments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    membership_id: Mapped[str] = mapped_column(ForeignKey("memberships.id"))
    role: Mapped[str] = mapped_column(String(32))
    scope_type: Mapped[str] = mapped_column(String(16))  # organization / area / machine
    scope_ids: Mapped[list] = mapped_column(JSON, default=list)  # slug участка или external_id станка
    membership: Mapped[Membership] = relationship(back_populates="assignments")


class AuthSession(Base):
    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


# ---------------------------------------------------------------- происхождение


class DataSource(Base):
    __tablename__ = "data_sources"
    __table_args__ = (UniqueConstraint("organization_id", "slug"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))
    kind: Mapped[str] = mapped_column(String(16), default="import")  # import / replay / simulation / demo


class ImportBatch(Base):
    __tablename__ = "import_batches"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    status: Mapped[str] = mapped_column(String(16), default="preview")  # preview / committed / rejected
    checksum: Mapped[str] = mapped_column(String(64))
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    committed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    report: Mapped[dict] = mapped_column(JSON, default=dict)
    files: Mapped[list[SourceFile]] = relationship(back_populates="batch", lazy="selectin")


class SourceFile(Base):
    __tablename__ = "source_files"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    batch_id: Mapped[str] = mapped_column(ForeignKey("import_batches.id"))
    filename: Mapped[str] = mapped_column(String(256))
    schema: Mapped[str] = mapped_column(String(32))
    sha256: Mapped[str] = mapped_column(String(64))
    content: Mapped[str] = mapped_column(Text)
    batch: Mapped[ImportBatch] = relationship(back_populates="files")


class RawRecord(Base):
    """Неизменяемый оригинал строки CSV. Повтор с тем же payload не дублируется, иной payload — конфликт."""

    __tablename__ = "raw_records"
    __table_args__ = (
        UniqueConstraint("organization_id", "source_id", "schema", "record_key"),
        Index("ix_raw_records_source_schema", "source_id", "schema"),
        Index("ix_raw_records_source_seq", "source_id", "seq"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    batch_id: Mapped[str | None] = mapped_column(
        ForeignKey("import_batches.id"), nullable=True
    )  # None — потоковое событие
    schema: Mapped[str] = mapped_column(String(32))
    record_key: Mapped[str] = mapped_column(String(256))
    filename: Mapped[str] = mapped_column(String(256))
    row_number: Mapped[int] = mapped_column(Integer)
    payload: Mapped[dict] = mapped_column(JSON)
    payload_hash: Mapped[str] = mapped_column(String(64))
    # Три времени из architecture.md: событие в payload, доступность сведений и фактическая запись на сервер.
    available_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    ingested_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, default=utcnow)
    seq: Mapped[int | None] = mapped_column(Integer, nullable=True)  # порядок поступления в потоке


# ---------------------------------------------------------------- наблюдения


class Shift(Base):
    __tablename__ = "shifts"
    __table_args__ = (
        UniqueConstraint("organization_id", "source_id", "machine_id", "external_id"),
        Index("ix_shifts_source_start", "source_id", "start"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    machine_id: Mapped[str] = mapped_column(ForeignKey("machines.id"))
    external_id: Mapped[str] = mapped_column(String(64))
    product: Mapped[str] = mapped_column(String(128))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    planned_seconds: Mapped[int] = mapped_column(Integer)
    ideal_cycle_s: Mapped[float] = mapped_column(Float)
    active_cavities: Mapped[int] = mapped_column(Integer)
    target_good: Mapped[int] = mapped_column(Integer)
    machine: Mapped[Machine] = relationship(lazy="joined")


class StateObservation(Base):
    __tablename__ = "state_observations"
    __table_args__ = (UniqueConstraint("shift_id", "record_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    # None — состояние ещё продолжается (поток событий): конец станет известен при смене состояния.
    end: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    state: Mapped[str] = mapped_column(String(16))


class Cycle(Base):
    __tablename__ = "cycles"
    __table_args__ = (UniqueConstraint("shift_id", "cycle_no"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    cycle_no: Mapped[int] = mapped_column(Integer)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    duration_s: Mapped[float] = mapped_column(Float)
    produced: Mapped[int] = mapped_column(Integer)


class ControllerMessage(Base):
    __tablename__ = "controller_messages"
    __table_args__ = (UniqueConstraint("shift_id", "record_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    time: Mapped[datetime] = mapped_column(UTCDateTime)
    message: Mapped[str] = mapped_column(Text)


class MasterNote(Base):
    __tablename__ = "master_notes"
    __table_args__ = (UniqueConstraint("shift_id", "record_id", "revision"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    comment: Mapped[str] = mapped_column(Text)
    origin: Mapped[str] = mapped_column(String(16), default="import")  # import / user
    author_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class QualitySummary(Base):
    __tablename__ = "quality_summaries"
    __table_args__ = (UniqueConstraint("shift_id", "revision"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    scope: Mapped[str] = mapped_column(String(32))
    produced: Mapped[int] = mapped_column(Integer)
    rejected: Mapped[int] = mapped_column(Integer)


class PlannedBreak(Base):
    __tablename__ = "planned_breaks"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)


# ---------------------------------------------------------------- разбор


class StopEvent(Base):
    __tablename__ = "stop_events"
    __table_args__ = (UniqueConstraint("shift_id", "state_record_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    state_record_id: Mapped[str] = mapped_column(String(64))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    shift: Mapped[Shift] = relationship(lazy="joined")


class CauseAssessment(Base):
    __tablename__ = "cause_assessments"
    __table_args__ = (Index("ix_cause_assessments_event_created", "event_id", "created_at"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    event_id: Mapped[str] = mapped_column(ForeignKey("stop_events.id"))
    status: Mapped[str] = mapped_column(
        String(32)
    )  # running / proposed / needs_clarification / insufficient_evidence / error
    category: Mapped[str | None] = mapped_column(String(32))
    explanation: Mapped[str | None] = mapped_column(Text)
    evidence_ids: Mapped[list] = mapped_column(JSON, default=list)
    conflict: Mapped[bool | None] = mapped_column(Boolean)
    provider: Mapped[str] = mapped_column(String(32))
    model: Mapped[str] = mapped_column(String(64))
    served_model: Mapped[str | None] = mapped_column(String(64))
    prompt_version: Mapped[str] = mapped_column(String(32))
    input_hash: Mapped[str] = mapped_column(String(64))
    input_record_ids: Mapped[list] = mapped_column(JSON, default=list)
    raw_output: Mapped[str | None] = mapped_column(Text)
    error_code: Mapped[str | None] = mapped_column(String(64))
    error_message: Mapped[str | None] = mapped_column(Text)
    request_id: Mapped[str | None] = mapped_column(String(128))
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class MasterDecision(Base):
    __tablename__ = "master_decisions"
    __table_args__ = (
        UniqueConstraint("event_id", "revision"),
        UniqueConstraint("event_id", "author_user_id", "idempotency_key"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    event_id: Mapped[str] = mapped_column(ForeignKey("stop_events.id"))
    revision: Mapped[int] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(String(32))
    comment: Mapped[str | None] = mapped_column(Text)
    based_on_assessment_id: Mapped[str | None] = mapped_column(ForeignKey("cause_assessments.id"))
    evidence_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)  # свидетельства на момент решения
    author_user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    idempotency_key: Mapped[str | None] = mapped_column(String(128))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    author: Mapped[User] = relationship(lazy="joined")


# ---------------------------------------------------------------- эмулятор


class SimulationRun(Base):
    """Прогон эмулятора: воспроизведение смены-шаблона в отдельный источник по виртуальным часам."""

    __tablename__ = "simulation_runs"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"), unique=True)
    template_shift_id: Mapped[str | None] = mapped_column(ForeignKey("shifts.id"), nullable=True)  # для replay
    scenario_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("scenario_versions.id"), nullable=True
    )  # для scenario
    seed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    start_date: Mapped[str | None] = mapped_column(String(10), nullable=True)  # первый день сценария, YYYY-MM-DD
    kind: Mapped[str] = mapped_column(String(16), default="replay")  # replay / scenario
    engine_version: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16))  # running / paused / completed / failed
    speed: Mapped[float] = mapped_column(Float)
    virtual_start: Mapped[datetime] = mapped_column(UTCDateTime)
    virtual_end: Mapped[datetime] = mapped_column(UTCDateTime)
    virtual_now: Mapped[datetime] = mapped_column(UTCDateTime)
    cursor: Mapped[int] = mapped_column(Integer, default=0)
    events_total: Mapped[int] = mapped_column(Integer)
    last_wall: Mapped[datetime | None] = mapped_column(UTCDateTime)
    error: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    # Оптимистическая блокировка: команда пользователя и фоновый тик не перетирают друг друга.
    __mapper_args__ = {"version_id_col": revision}


# ---------------------------------------------------------------- участники и доступ (экран 17)


class Invitation(Base):
    """Одноразовая ссылка с ограниченным сроком; хранится только хеш токена."""

    __tablename__ = "invitations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    label: Mapped[str | None] = mapped_column(String(128))
    assignments: Mapped[list] = mapped_column(JSON)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)
    accepted_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    accepted_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)


class AccessAudit(Base):
    """История административных изменений доступа без содержимого производственных записей."""

    __tablename__ = "access_audit"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    actor_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    membership_id: Mapped[str | None] = mapped_column(ForeignKey("memberships.id"))
    invitation_id: Mapped[str | None] = mapped_column(ForeignKey("invitations.id"))
    action: Mapped[str] = mapped_column(String(32))
    before: Mapped[dict | list | None] = mapped_column(JSON)
    after: Mapped[dict | list | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


# ---------------------------------------------------------------- сценарии и прогноз (экраны 05, 06, 07)


class ScenarioDraft(Base):
    """Черновик сценария: описание, условия (spec), результат проверки. Ошибка ввода не теряет черновик."""

    __tablename__ = "scenario_drafts"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    description: Mapped[str] = mapped_column(Text, default="")
    spec: Mapped[dict] = mapped_column(JSON)
    validation: Mapped[dict] = mapped_column(JSON, default=dict)
    effects_origin: Mapped[str] = mapped_column(String(16), default="manual")  # manual / ai
    ai_explanation: Mapped[str | None] = mapped_column(Text)
    ai_error: Mapped[str | None] = mapped_column(Text)
    ai_model: Mapped[str | None] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ScenarioVersion(Base):
    """Неизменяемая проверенная версия условий; изменения создают новую версию и новый прогон."""

    __tablename__ = "scenario_versions"
    __table_args__ = (UniqueConstraint("draft_id", "version"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    draft_id: Mapped[str] = mapped_column(ForeignKey("scenario_drafts.id"))
    version: Mapped[int] = mapped_column(Integer)
    schema_version: Mapped[str] = mapped_column(String(16), default="v1")
    spec: Mapped[dict] = mapped_column(JSON)
    description: Mapped[str] = mapped_column(Text, default="")
    effects_origin: Mapped[str] = mapped_column(String(16), default="manual")
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Forecast(Base):
    """Выпущенный прогноз неизменяем: момент выпуска, отсечка входов, цель, версия модели, значение, основания."""

    __tablename__ = "forecasts"
    __table_args__ = (UniqueConstraint("run_id", "target_shift"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    run_id: Mapped[str] = mapped_column(ForeignKey("simulation_runs.id"))
    issued_at: Mapped[datetime] = mapped_column(UTCDateTime)  # виртуальное время выпуска
    cutoff: Mapped[datetime] = mapped_column(UTCDateTime)  # входы доступны строго до этой отсечки
    target_shift: Mapped[str] = mapped_column(String(32))
    target_start: Mapped[datetime] = mapped_column(UTCDateTime)
    target_end: Mapped[datetime] = mapped_column(UTCDateTime)
    target_good: Mapped[int] = mapped_column(Integer)  # заранее известное задание
    model_version: Mapped[str] = mapped_column(String(32))
    predicted_good: Mapped[int] = mapped_column(Integer)
    range_low: Mapped[int] = mapped_column(Integer)
    range_high: Mapped[int] = mapped_column(Integer)
    n_observations: Mapped[int] = mapped_column(Integer)
    basis: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ForecastEvaluation(Base):
    __tablename__ = "forecast_evaluations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    forecast_id: Mapped[str] = mapped_column(ForeignKey("forecasts.id"), unique=True)
    status: Mapped[str] = mapped_column(String(16))  # evaluated / deferred
    actual_good: Mapped[int | None] = mapped_column(Integer)
    abs_error: Mapped[int | None] = mapped_column(Integer)
    in_range: Mapped[bool | None] = mapped_column(Boolean)
    reason: Mapped[str | None] = mapped_column(String(64))
    evaluated_at: Mapped[datetime] = mapped_column(UTCDateTime)  # виртуальное время проверки
