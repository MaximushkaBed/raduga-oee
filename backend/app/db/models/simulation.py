"""Черновики, версии сценариев и запуски эмулятора."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, new_id
from app.db.types import UTCDateTime, utcnow


class ScenarioDraft(Base):
    """Черновик сценария: описание, условия (spec), результат проверки. Ошибка ввода не теряет черновик."""

    __tablename__ = "scenario_drafts"
    __table_args__ = (UniqueConstraint("organization_id", "id", name="uq_scenario_drafts_organization_id_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.id"))  # черновик виден и правится только владельцем
    description: Mapped[str] = mapped_column(Text, default="")  # описание словами — вход для ИИ
    spec: Mapped[dict] = mapped_column(JSON)  # условия ScenarioSpecV1
    validation: Mapped[dict] = mapped_column(JSON, default=dict)  # {"ok", "errors", "warnings"} последней проверки
    effects_origin: Mapped[str] = mapped_column(String(16), default="manual")  # manual / ai
    ai_explanation: Mapped[str | None] = mapped_column(Text)
    ai_error: Mapped[str | None] = mapped_column(Text)
    ai_model: Mapped[str | None] = mapped_column(String(64))
    revision: Mapped[int] = mapped_column(Integer, default=1)  # для expected_revision при правке
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ScenarioVersion(Base):
    """Неизменяемая проверенная версия условий; изменения создают новую версию и новый прогон."""

    __tablename__ = "scenario_versions"
    __table_args__ = (
        UniqueConstraint("draft_id", "version"),
        UniqueConstraint("organization_id", "id", name="uq_scenario_versions_organization_id_id"),
        ForeignKeyConstraint(
            ["organization_id", "draft_id"],
            ["scenario_drafts.organization_id", "scenario_drafts.id"],
            name="fk_scenario_versions_scenario_drafts_scope",
        ),
    )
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


class SimulationRun(Base):
    """Прогон эмулятора: воспроизведение смены-шаблона или сценарий, в отдельный источник по виртуальным часам."""

    __tablename__ = "simulation_runs"
    __table_args__ = (
        CheckConstraint("consecutive_tick_failures >= 0", name="ck_simulation_runs_tick_failures"),
        # цель ссылки прогноза: прогноз и прогон из одной организации
        UniqueConstraint("organization_id", "id", name="uq_simulation_runs_organization_id_id"),
        # шаблон и версия сценария необязательны (NULL — FK не проверяется), но если заданы — свои
        ForeignKeyConstraint(
            ["organization_id", "template_shift_id"],
            ["shifts.organization_id", "shifts.id"],
            name="fk_simulation_runs_shifts_scope",
        ),
        ForeignKeyConstraint(
            ["organization_id", "scenario_version_id"],
            ["scenario_versions.organization_id", "scenario_versions.id"],
            name="fk_simulation_runs_scenario_versions_scope",
        ),
        ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["data_sources.organization_id", "data_sources.id"],
            name="fk_simulation_runs_data_sources_scope",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"), unique=True)  # у каждого прогона свой
    template_shift_id: Mapped[str | None] = mapped_column(ForeignKey("shifts.id"), nullable=True)  # для replay
    scenario_version_id: Mapped[str | None] = mapped_column(
        ForeignKey("scenario_versions.id"), nullable=True
    )  # для scenario
    seed: Mapped[int | None] = mapped_column(Integer, nullable=True)  # seed генератора: тот же seed — те же события
    start_date: Mapped[str | None] = mapped_column(String(10), nullable=True)  # первый день сценария, YYYY-MM-DD
    kind: Mapped[str] = mapped_column(String(16), default="replay")  # replay / scenario
    engine_version: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16))  # running / paused / completed / failed
    speed: Mapped[float] = mapped_column(Float)  # множитель: виртуальных секунд за секунду реального времени
    virtual_start: Mapped[datetime] = mapped_column(UTCDateTime)
    virtual_end: Mapped[datetime] = mapped_column(UTCDateTime)
    virtual_now: Mapped[datetime] = mapped_column(UTCDateTime)  # граница известного: позже — ещё «не произошло»
    consecutive_tick_failures: Mapped[int] = mapped_column(Integer, server_default="0")
    cursor: Mapped[int] = mapped_column(Integer, default=0)  # сколько событий из подготовленного списка доставлено
    events_total: Mapped[int] = mapped_column(Integer)
    last_wall: Mapped[datetime | None] = mapped_column(UTCDateTime)  # реальное время прошлого тика движка
    error: Mapped[str | None] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(Integer, default=0)
    created_by: Mapped[str] = mapped_column(ForeignKey("users.id"))  # владелец: только он управляет прогоном
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime)

    # Оптимистическая блокировка: команда пользователя и фоновый тик не перетирают друг друга.
    __mapper_args__ = {"version_id_col": revision}
