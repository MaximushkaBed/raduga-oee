"""Смена, производственные наблюдения, выпуск, качество и плановые перерывы."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Float,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    column,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, new_id
from app.db.types import UTCDateTime

if TYPE_CHECKING:
    from app.db.models.equipment import Machine


# Наибольшее конечное значение double. Вместе с «x > 0» условие «x <= MAX» пропускает только конечные
# положительные числа: +inf больше MAX, а NaN в PostgreSQL больше любого числа.
# Текст совпадает с ck_* миграции da71c08b4f21.
MAX_FINITE_DOUBLE = "1.7976931348623157e308"


class Shift(Base):
    """Смена на станке: окно, плановое время, норматив и задание. Основа всех расчётов metrics."""

    __tablename__ = "shifts"
    __table_args__ = (
        UniqueConstraint("organization_id", "source_id", "machine_id", "external_id"),
        Index("ix_shifts_source_start", "source_id", "start"),
        # цель ссылки остановки: смена той же организации и того же источника
        UniqueConstraint("organization_id", "source_id", "id", name="uq_shifts_organization_id_source_id_id"),
        # цель ссылки прогона-воспроизведения: шаблон берётся из своей организации, источник у прогона свой
        UniqueConstraint("organization_id", "id", name="uq_shifts_organization_id_id"),
        ForeignKeyConstraint(
            ["organization_id", "machine_id"],
            ["machines.organization_id", "machines.id"],
            name="fk_shifts_machines_scope",
        ),
        ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["data_sources.organization_id", "data_sources.id"],
            name="fk_shifts_data_sources_scope",
        ),
        CheckConstraint(
            '"end" > start AND planned_seconds > 0 AND active_cavities > 0 AND target_good >= 0'
            f" AND ideal_cycle_s > 0 AND ideal_cycle_s <= {MAX_FINITE_DOUBLE}",
            name="ck_shifts_basis",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    machine_id: Mapped[str] = mapped_column(ForeignKey("machines.id"))
    external_id: Mapped[str] = mapped_column(String(64))  # обозначение в данных, например S01
    product: Mapped[str] = mapped_column(String(128))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    planned_seconds: Mapped[int] = mapped_column(Integer)  # Tплан: окно смены без согласованных перерывов
    ideal_cycle_s: Mapped[float] = mapped_column(Float)  # идеальный цикл, секунды
    active_cavities: Mapped[int] = mapped_column(Integer)  # гнёзд в форме: штук за цикл
    target_good: Mapped[int] = mapped_column(Integer)  # сменное задание, годных штук
    telemetry_revision: Mapped[int] = mapped_column(BigInteger, server_default="0")
    # joined: станок нужен почти всегда — права проверяются по machine.external_id.
    # foreign_keys: к machines ведут два FK (простой и fk_shifts_machines_scope); соединяем по простому,
    # иначе organization_id попал бы в условие соединения и в синхронизацию при присвоении станка.
    machine: Mapped[Machine] = relationship(lazy="joined", foreign_keys=[machine_id])


class StateObservation(Base):
    """Интервал состояния станка: RUN, STOP, BREAK или NO_SIGNAL («неизвестно», а не простой)."""

    __tablename__ = "state_observations"
    __table_args__ = (
        # прежний UNIQUE служит и целью fk_stop_events_state_record
        UniqueConstraint("shift_id", "record_id"),
        # end = NULL — состояние ещё длится; NO_SIGNAL — «неизвестно», а не простой
        CheckConstraint(
            """("end" IS NULL OR "end" > start) AND state IN ('RUN','STOP','BREAK','NO_SIGNAL')""",
            name="ck_state_observations_window",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    # None — состояние ещё продолжается (поток событий): конец станет известен при смене состояния.
    end: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    state: Mapped[str] = mapped_column(String(16))


class Cycle(Base):
    """Цикл литья: момент завершения, длительность (секунды) и число отлитых деталей."""

    __tablename__ = "cycles"
    __table_args__ = (
        UniqueConstraint("shift_id", "cycle_no"),
        CheckConstraint(
            f"cycle_no > 0 AND produced >= 0 AND duration_s > 0 AND duration_s <= {MAX_FINITE_DOUBLE}",
            name="ck_cycles_counts",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    cycle_no: Mapped[int] = mapped_column(Integer)  # порядковый номер; разрыв в номерах завершает эпизод замедления
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    duration_s: Mapped[float] = mapped_column(Float)
    produced: Mapped[int] = mapped_column(Integer)


class ControllerMessage(Base):
    """Сообщение контроллера станка — одно из двух типов свидетельств для разбора остановки."""

    __tablename__ = "controller_messages"
    __table_args__ = (
        UniqueConstraint("shift_id", "record_id"),
        Index("ix_shifts_message_fts", text("to_tsvector('russian'::regconfig, message)"), postgresql_using="gin"),
        Index(
            "ix_shifts_message_substring",
            func.lower(column("message")).label("search_text"),
            postgresql_using="gin",
            postgresql_ops={"search_text": "public.gin_trgm_ops"},
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    time: Mapped[datetime] = mapped_column(UTCDateTime)
    message: Mapped[str] = mapped_column(Text)


class QualitySummary(Base):
    """Сводка ОТК за смену (произведено и брак, штуки); действует последняя версия."""

    __tablename__ = "quality_summaries"
    __table_args__ = (
        UniqueConstraint("shift_id", "revision"),
        CheckConstraint(
            "revision > 0 AND rejected >= 0 AND produced >= rejected"
            " AND scope IN ('whole_shift','observed_cycles_only')",
            name="ck_quality_summaries_counts",
        ),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    revision: Mapped[int] = mapped_column(Integer, default=1)
    # whole_shift — вся смена; observed_cycles_only — только наблюдённые циклы: итоговый OEE тогда неизвестен
    scope: Mapped[str] = mapped_column(String(32))
    produced: Mapped[int] = mapped_column(Integer)
    rejected: Mapped[int] = mapped_column(Integer)


class PlannedBreak(Base):
    """Согласованный перерыв: исключается из планового времени, а не считается простоем."""

    __tablename__ = "planned_breaks"
    __table_args__ = (CheckConstraint('"end" > start', name="ck_planned_breaks_window"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)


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
