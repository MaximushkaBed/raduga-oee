"""Доменная модель (SQLAlchemy): доступ, происхождение данных, наблюдения смены, разбор остановок,
эмулятор, сценарии и прогнозы.

Принципы схемы:
- каждая производственная запись принадлежит организации и источнику (organization_id, source_id прямо
  или через смену): данные разных компаний и разных источников (импорт, поток, прогоны) не смешиваются;
- исходные строки (raw_records) неизменяемы; смены, состояния, циклы и сообщения — их разобранная форма
  (docs/architecture/adr/0003-immutable-source-records.md);
- пользовательские изменения не переписывают строки, а добавляют версии: master_decisions.revision,
  master_notes.revision, memberships.revision (adr/0006-versioned-decisions-and-concurrency.md);
- время хранится в UTC (UTCDateTime), длительности — секунды, количества — штуки.

Что модуль намеренно НЕ делает: не содержит бизнес-логики и расчётов (services.py, metrics.py).
Схема меняется только миграцией Alembic (alembic revision --autogenerate) — правка класса без
миграции рассинхронизирует БД.
"""

from __future__ import annotations

import uuid
from datetime import datetime

from sqlalchemy import JSON, Boolean, Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .db import Base, UTCDateTime, utcnow


def new_id() -> str:
    """Первичный ключ — случайный UUID4 строкой: id не выдаёт порядок и число записей."""
    return str(uuid.uuid4())


# =====================================================================================================
# Доступ: пользователи, организации, членство и роли (ADR-0007)
# =====================================================================================================


class User(Base):
    """Личная учётная запись человека; одна на все организации, где он участник."""

    __tablename__ = "users"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    username: Mapped[str] = mapped_column(String(64), unique=True)  # хранится в нижнем регистре
    display_name: Mapped[str] = mapped_column(String(128))
    email: Mapped[str | None] = mapped_column(String(256))
    password_hash: Mapped[str] = mapped_column(String(256))  # pbkdf2_sha256$итерации$соль$хеш
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)  # False — вход запрещён везде
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Organization(Base):
    """Компания-арендатор: граница видимости всех данных."""

    __tablename__ = "organizations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    slug: Mapped[str] = mapped_column(String(64), unique=True)  # в URL API: /organizations/{slug}
    title: Mapped[str] = mapped_column(String(128))


class Area(Base):
    """Производственный участок организации — область для назначений ролей уровня «участок»."""

    __tablename__ = "areas"
    __table_args__ = (UniqueConstraint("organization_id", "slug"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))


class Machine(Base):
    """Станок (термопластавтомат); принадлежит участку. Права проверяются именно по станку."""

    __tablename__ = "machines"
    __table_args__ = (UniqueConstraint("organization_id", "external_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    area_id: Mapped[str] = mapped_column(ForeignKey("areas.id"))
    external_id: Mapped[str] = mapped_column(String(64))  # обозначение в данных станка, например TPA-01
    title: Mapped[str] = mapped_column(String(128))


class Membership(Base):
    """Членство пользователя в организации; неактивное членство равносильно отсутствию (404)."""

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
    # selectin: назначения нужны почти при каждой проверке прав, грузим их одним дополнительным запросом
    assignments: Mapped[list[RoleAssignment]] = relationship(
        back_populates="membership", lazy="selectin", cascade="all, delete-orphan"
    )


class RoleAssignment(Base):
    """Назначение роли участнику с областью: вся организация, участки или отдельные станки."""

    __tablename__ = "role_assignments"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    membership_id: Mapped[str] = mapped_column(ForeignKey("memberships.id"))
    role: Mapped[str] = mapped_column(String(32))  # ключ роли из permissions.json
    scope_type: Mapped[str] = mapped_column(String(16))  # organization / area / machine
    scope_ids: Mapped[list] = mapped_column(JSON, default=list)  # slug участка или external_id станка
    membership: Mapped[Membership] = relationship(back_populates="assignments")


class AuthSession(Base):
    """Сессия входа. Ключ — SHA-256 токена из cookie: утечка таблицы не даёт рабочих токенов."""

    __tablename__ = "auth_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[str] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UTCDateTime)


# =====================================================================================================
# Происхождение: источники, пакеты импорта, исходные строки (ADR-0003, ADR-0008)
# =====================================================================================================


class DataSource(Base):
    """Источник данных: учебный импорт, поток со станка или отдельный источник каждого прогона эмулятора."""

    __tablename__ = "data_sources"
    __table_args__ = (UniqueConstraint("organization_id", "slug"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))
    # import — CSV; stream — HTTP-поток; replay — воспроизведение смены; simulation — прогон по сценарию
    kind: Mapped[str] = mapped_column(String(16), default="import")


class ImportBatch(Base):
    """Пакет импорта: сначала предпросмотр (ничего не попадает в аналитику), затем принятие."""

    __tablename__ = "import_batches"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    status: Mapped[str] = mapped_column(String(16), default="preview")  # preview / committed / rejected
    checksum: Mapped[str] = mapped_column(String(64))  # SHA-256 содержимого пакета
    created_by: Mapped[str | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    committed_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
    report: Mapped[dict] = mapped_column(JSON, default=dict)  # файлы, смены, ошибки (файл, строка, поле, код)
    files: Mapped[list[SourceFile]] = relationship(back_populates="batch", lazy="selectin")


class SourceFile(Base):
    """Загруженный файл пакета целиком — чтобы принятие проверяло ровно то, что было в предпросмотре."""

    __tablename__ = "source_files"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    batch_id: Mapped[str] = mapped_column(ForeignKey("import_batches.id"))
    filename: Mapped[str] = mapped_column(String(256))
    schema: Mapped[str] = mapped_column(String(32))  # тип файла: shifts, states, cycles, messages, notes, …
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
    record_key: Mapped[str] = mapped_column(String(256))  # естественный ключ: «станок|смена[|record_id, № цикла…]»
    filename: Mapped[str] = mapped_column(String(256))
    row_number: Mapped[int] = mapped_column(Integer)  # номер строки в исходном файле — для «Открыть в источнике»
    payload: Mapped[dict] = mapped_column(JSON)  # поля строки как пришли
    payload_hash: Mapped[str] = mapped_column(String(64))  # SHA-256 payload: отличает повтор от конфликта
    # Три времени из architecture.md: событие в payload, доступность сведений и фактическая запись на сервер.
    available_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    ingested_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True, default=utcnow)
    seq: Mapped[int | None] = mapped_column(Integer, nullable=True)  # порядок поступления в потоке


# =====================================================================================================
# Наблюдения смены: разобранная форма исходных строк
# =====================================================================================================


class Shift(Base):
    """Смена на станке: окно, плановое время, норматив и задание. Основа всех расчётов metrics."""

    __tablename__ = "shifts"
    __table_args__ = (
        UniqueConstraint("organization_id", "source_id", "machine_id", "external_id"),
        Index("ix_shifts_source_start", "source_id", "start"),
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
    # joined: станок нужен почти всегда — права проверяются по machine.external_id
    machine: Mapped[Machine] = relationship(lazy="joined")


class StateObservation(Base):
    """Интервал состояния станка: RUN, STOP, BREAK или NO_SIGNAL («неизвестно», а не простой)."""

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
    """Цикл литья: момент завершения, длительность (секунды) и число отлитых деталей."""

    __tablename__ = "cycles"
    __table_args__ = (UniqueConstraint("shift_id", "cycle_no"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    cycle_no: Mapped[int] = mapped_column(Integer)  # порядковый номер; разрыв в номерах завершает эпизод замедления
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    duration_s: Mapped[float] = mapped_column(Float)
    produced: Mapped[int] = mapped_column(Integer)


class ControllerMessage(Base):
    """Сообщение контроллера станка — одно из двух типов свидетельств для разбора остановки."""

    __tablename__ = "controller_messages"
    __table_args__ = (UniqueConstraint("shift_id", "record_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    record_id: Mapped[str] = mapped_column(String(64))
    time: Mapped[datetime] = mapped_column(UTCDateTime)
    message: Mapped[str] = mapped_column(Text)


class MasterNote(Base):
    """Запись мастера об интервале смены — второй тип свидетельств; импортированная или добавленная в системе.

    Версионируется: правка — новая строка с тем же record_id и revision + 1, прежняя остаётся.
    """

    __tablename__ = "master_notes"
    __table_args__ = (UniqueConstraint("shift_id", "record_id", "revision"),)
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


class QualitySummary(Base):
    """Сводка ОТК за смену (произведено и брак, штуки); действует последняя версия."""

    __tablename__ = "quality_summaries"
    __table_args__ = (UniqueConstraint("shift_id", "revision"),)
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
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)


# =====================================================================================================
# Разбор остановок: событие, оценка ИИ, решение мастера (ADR-0005, ADR-0006)
# =====================================================================================================


class StopEvent(Base):
    """Остановка для разбора: закрытый интервал STOP; создаётся, только когда конец STOP известен."""

    __tablename__ = "stop_events"
    __table_args__ = (UniqueConstraint("shift_id", "state_record_id"),)
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    shift_id: Mapped[str] = mapped_column(ForeignKey("shifts.id"))
    state_record_id: Mapped[str] = mapped_column(String(64))  # record_id исходного состояния STOP
    start: Mapped[datetime] = mapped_column(UTCDateTime)
    end: Mapped[datetime] = mapped_column(UTCDateTime)
    shift: Mapped[Shift] = relationship(lazy="joined")


class CauseAssessment(Base):
    """Оценка причины остановки моделью: каждая попытка — отдельная запись, прежние не переписываются.

    Хранит вывод модели и его происхождение (провайдер, модель, версия промпта, хеш входа, переданные записи),
    чтобы было видно, на чём основана подсказка и устарела ли она.
    """

    __tablename__ = "cause_assessments"
    __table_args__ = (Index("ix_cause_assessments_event_created", "event_id", "created_at"),)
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


# =====================================================================================================
# Эмулятор (ADR-0009)
# =====================================================================================================


class SimulationRun(Base):
    """Прогон эмулятора: воспроизведение смены-шаблона или сценарий, в отдельный источник по виртуальным часам."""

    __tablename__ = "simulation_runs"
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


# =====================================================================================================
# Участники и доступ (экран 17)
# =====================================================================================================


class Invitation(Base):
    """Одноразовая ссылка с ограниченным сроком; хранится только хеш токена."""

    __tablename__ = "invitations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    label: Mapped[str | None] = mapped_column(String(128))
    assignments: Mapped[list] = mapped_column(JSON)  # назначения, которые получит принявший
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
    actor_user_id: Mapped[str | None] = mapped_column(ForeignKey("users.id"))  # кто сделал изменение
    membership_id: Mapped[str | None] = mapped_column(ForeignKey("memberships.id"))
    invitation_id: Mapped[str | None] = mapped_column(ForeignKey("invitations.id"))
    action: Mapped[str] = mapped_column(String(32))  # assignments_changed, member_disabled, invitation_created, …
    before: Mapped[dict | list | None] = mapped_column(JSON)
    after: Mapped[dict | list | None] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


# =====================================================================================================
# Сценарии и прогноз (экраны 05, 06, 07; ADR-0010, ADR-0011)
# =====================================================================================================


class ScenarioDraft(Base):
    """Черновик сценария: описание, условия (spec), результат проверки. Ошибка ввода не теряет черновик."""

    __tablename__ = "scenario_drafts"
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
    target_shift: Mapped[str] = mapped_column(String(32))  # external_id прогнозируемой смены
    target_start: Mapped[datetime] = mapped_column(UTCDateTime)
    target_end: Mapped[datetime] = mapped_column(UTCDateTime)
    target_good: Mapped[int] = mapped_column(Integer)  # заранее известное задание
    model_version: Mapped[str] = mapped_column(String(32))
    predicted_good: Mapped[int] = mapped_column(Integer)  # прогноз годных, штуки
    range_low: Mapped[int] = mapped_column(Integer)  # нижняя граница диапазона, штуки
    range_high: Mapped[int] = mapped_column(Integer)
    n_observations: Mapped[int] = mapped_column(Integer)  # число полных смен в основании прогноза
    basis: Mapped[dict] = mapped_column(JSON)  # метод, входные смены, наклон и разброс — откуда взялось число
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ForecastEvaluation(Base):
    """Проверка прогноза по факту целевой смены; хранится отдельно, чтобы сам прогноз не менялся."""

    __tablename__ = "forecast_evaluations"
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    forecast_id: Mapped[str] = mapped_column(ForeignKey("forecasts.id"), unique=True)
    status: Mapped[str] = mapped_column(String(16))  # evaluated / deferred
    actual_good: Mapped[int | None] = mapped_column(Integer)  # None, если факт неполон (deferred)
    abs_error: Mapped[int | None] = mapped_column(Integer)  # |факт − прогноз|, штуки
    in_range: Mapped[bool | None] = mapped_column(Boolean)
    reason: Mapped[str | None] = mapped_column(String(64))  # почему отложено, например no_signal
    evaluated_at: Mapped[datetime] = mapped_column(UTCDateTime)  # виртуальное время проверки
