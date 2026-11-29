"""Источники, предпросмотр поставок и происхождение строк CSV."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON,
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


class DataSource(Base):
    """Источник данных: учебный импорт, поток со станка или отдельный источник каждого прогона эмулятора."""

    __tablename__ = "data_sources"
    __table_args__ = (
        UniqueConstraint("organization_id", "slug"),
        UniqueConstraint("organization_id", "id", name="uq_data_sources_organization_id_id"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    organization_id: Mapped[str] = mapped_column(ForeignKey("organizations.id"))
    slug: Mapped[str] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(String(128))
    # import — CSV; stream — HTTP-поток; replay — воспроизведение смены; simulation — прогон по сценарию
    kind: Mapped[str] = mapped_column(String(16), default="import")


class ImportBatch(Base):
    """Пакет импорта: сначала предпросмотр (ничего не попадает в аналитику), затем принятие."""

    __tablename__ = "import_batches"
    __table_args__ = (
        # цель ссылки исходной строки: пакет обязан быть того же источника и той же организации
        UniqueConstraint("organization_id", "source_id", "id", name="uq_import_batches_organization_id_source_id_id"),
        ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["data_sources.organization_id", "data_sources.id"],
            name="fk_import_batches_data_sources_scope",
        ),
    )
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
        ForeignKeyConstraint(
            ["organization_id", "source_id"],
            ["data_sources.organization_id", "data_sources.id"],
            name="fk_raw_records_data_sources_scope",
        ),
        # batch_id = NULL у потоковых событий: составной FK тогда не проверяется (MATCH SIMPLE)
        ForeignKeyConstraint(
            ["organization_id", "source_id", "batch_id"],
            ["import_batches.organization_id", "import_batches.source_id", "import_batches.id"],
            name="fk_raw_records_import_batches_scope",
        ),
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
    seq: Mapped[int | None] = mapped_column(Integer, nullable=True)
