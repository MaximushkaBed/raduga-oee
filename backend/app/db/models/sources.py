"""Источники, предпросмотр поставок и происхождение строк CSV."""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    literal,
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
    # import — CSV; stream — HTTP-поток; replay — воспроизведение смены; simulation — прогон по сценарию;
    # showcase — витринный CSV-набор для показа (демо-участок), не источник по умолчанию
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
    files: Mapped[list[SourceFile]] = relationship(
        back_populates="batch", order_by=lambda: (SourceFile.position.asc().nulls_last(), SourceFile.id)
    )


class SourceFile(Base):
    """Переданный файл пакета байт в байт — чтобы принятие проверяло ровно то, что было в предпросмотре.

    Хранятся все файлы пакета, включая пустые, не в UTF-8 и с неизвестным заголовком: по ним вместе
    сверяется контрольная сумма пакета. Содержимое не попадает в отчёт и в JSON API.
    """

    __tablename__ = "source_files"
    __table_args__ = (
        CheckConstraint("(content_bytes IS NULL) <> (legacy_text IS NULL)", name="ck_source_files_archive_content"),
        Index("ix_source_files_batch_position", "batch_id", "position"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    batch_id: Mapped[str] = mapped_column(ForeignKey("import_batches.id"))
    # Порядок файлов в запросе: от него зависят порядок отчёта и то, чья строка-повтор внутри пакета станет новой.
    position: Mapped[int | None] = mapped_column(Integer)
    filename: Mapped[str] = mapped_column(String(256))
    # тип файла: shifts, states, cycles, messages, notes, …; unknown — файл не распознан
    schema: Mapped[str] = mapped_column(String(32))
    sha256: Mapped[str] = mapped_column(String(64))  # SHA-256 исходных байтов
    content_bytes: Mapped[bytes | None] = mapped_column(LargeBinary)
    # Если старый текст не дал исходный SHA-256, оставляем его для ручной сверки.
    legacy_text: Mapped[str | None] = mapped_column(Text)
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


def payload_identifier(field: str):
    """SQL-идентификатор исходной строки с тем же удалением краевых пробелов, что у CSV-парсера."""
    # unistr сохраняет определение индекса читаемым, в том числе для табуляции и переводов строк.
    whitespace = (
        r"\0009\000A\000B\000C\000D\001C\001D\001E\001F\0020\0085\00A0\1680\2000\2001"
        r"\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000"
    )
    # Поле и набор пробелов постоянны для каждого запроса, в том числе в подготовленном плане.
    value = RawRecord.payload.op("->>", return_type=String())(literal(field, literal_execute=True))
    return func.btrim(value, func.unistr(literal(whitespace, literal_execute=True)))


Index(
    "ix_raw_records_csv_shift",
    RawRecord.source_id,
    payload_identifier("machine_id"),
    payload_identifier("shift_id"),
    postgresql_where=RawRecord.batch_id.is_not(None),
)
