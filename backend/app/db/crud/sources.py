"""Источники, пакеты и архив исходных строк в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import Row, case, func, select, tuple_
from sqlalchemy.orm import Session

from app.db.models.shifts import (
    Shift,
)
from app.db.models.sources import DataSource, ImportBatch, RawRecord, SourceFile, payload_identifier


def sources_for_org(db: Session, org_id: str) -> Sequence[DataSource]:
    """Первым для выбора идёт импорт кейса, затем остальные импорты, поток, повторы и витрина."""
    kind_order = case({"import": 0, "stream": 1, "replay": 2, "showcase": 3}, value=DataSource.kind, else_=9)
    case_import = (DataSource.kind == "import") & (DataSource.slug == "training-01")
    return db.scalars(
        select(DataSource)
        .where(DataSource.organization_id == org_id)
        .order_by(kind_order, case_import.desc(), DataSource.slug)
    ).all()


def get_data_source(db: Session, identifier: str) -> DataSource | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(DataSource, identifier)


def last_cycle(db: Session, source_id: str) -> RawRecord | None:
    """Последний опубликованный цикл по порядку событий источника."""
    return db.scalar(
        select(RawRecord)
        .where(RawRecord.source_id == source_id, RawRecord.schema == "cycles")
        .order_by(RawRecord.seq.desc())
        .limit(1)
    )


def recent_non_cycles(db: Session, source_id: str, limit: int) -> Sequence[RawRecord]:
    """Последние события источника для ленты прогона, исключая частые циклы."""
    return db.scalars(
        select(RawRecord)
        .where(RawRecord.source_id == source_id, RawRecord.schema != "cycles")
        .order_by(RawRecord.seq.desc())
        .limit(limit)
    ).all()


def schema_counts(db: Session, source_id: str) -> Sequence[Row]:
    """Количество уже принятых событий по каждой схеме источника."""
    return db.execute(
        select(RawRecord.schema, func.count()).where(RawRecord.source_id == source_id).group_by(RawRecord.schema)
    ).all()


def batch_source_id(db: Session, batch_id: str, org_id: str) -> str | None:
    """Источник пакета в рамках заданной организации."""
    return db.scalar(
        select(ImportBatch.source_id).where(ImportBatch.id == batch_id, ImportBatch.organization_id == org_id)
    )


def lock_source(db: Session, source_id: str, org_id: str) -> DataSource | None:
    """Читает свежую строку источника под блокировкой до конца импорта."""
    return db.scalar(
        select(DataSource)
        .where(DataSource.id == source_id, DataSource.organization_id == org_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def lock_batch(db: Session, batch_id: str, org_id: str) -> ImportBatch | None:
    """Читает свежую строку пакета в его организации после блокировки источника."""
    return db.scalar(
        select(ImportBatch)
        .where(ImportBatch.id == batch_id, ImportBatch.organization_id == org_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def last_sequence(db: Session, source_id: str) -> int | None:
    """Последний принятый номер события источника, None для пустого потока."""
    return db.scalar(select(func.max(RawRecord.seq)).where(RawRecord.source_id == source_id))


def record_by_key(db: Session, org_id: str, source_id: str, schema: str, key: str) -> RawRecord | None:
    """Ищет исходную строку по ключу и схеме внутри источника и организации."""
    return db.scalar(
        select(RawRecord).where(
            RawRecord.organization_id == org_id,
            RawRecord.source_id == source_id,
            RawRecord.schema == schema,
            RawRecord.record_key == key,
        )
    )


def visible_file_counts(db: Session, source: DataSource, machines: set[str]) -> Sequence[Row]:
    """Сгруппировать первые принятые оригиналы, сохранив происхождение и область станков."""
    columns = (RawRecord.batch_id, RawRecord.schema, RawRecord.filename)
    return db.execute(
        select(*columns, func.count().label("records"))
        .where(
            RawRecord.organization_id == source.organization_id,
            RawRecord.source_id == source.id,
            RawRecord.batch_id.is_not(None),
            payload_identifier("machine_id").in_(machines),
        )
        .group_by(*columns)
        .order_by(*columns)
    ).all()


def find_source(db: Session, org_id: str, slug: str, *, for_update: bool = False) -> DataSource | None:
    """Ищет источник в организации, при записи блокирует найденную строку."""
    query = select(DataSource).where(DataSource.organization_id == org_id, DataSource.slug == slug)
    return db.scalar(query.with_for_update() if for_update else query)


def template_records(db: Session, shift: Shift, *, legacy: bool) -> Sequence[Row]:
    """Исходные строки смены в стабильном порядке файлов с правилами версии движка."""
    query = select(RawRecord.schema, RawRecord.payload).where(RawRecord.source_id == shift.source_id)
    if legacy:
        # Сохранённые прогоны v1 сопоставляли исходные ячейки буквально и допускали строки потока.
        query = query.where(
            RawRecord.payload["machine_id"].as_string() == shift.machine.external_id,
            RawRecord.payload["shift_id"].as_string() == shift.external_id,
        )
    else:
        query = query.where(
            RawRecord.batch_id.is_not(None),
            payload_identifier("machine_id") == shift.machine.external_id,
            payload_identifier("shift_id") == shift.external_id,
        )
    # При одинаковом времени события одного типа сохраняют порядок строк исходного файла.
    query = query.order_by(RawRecord.filename, RawRecord.row_number, RawRecord.id)
    return db.execute(query).all()


def record_page(
    db: Session,
    org_id: str,
    source_id: str,
    schema: str,
    machines: set[str],
    *,
    limit: int,
    cursor: str | None,
    batch_id: str | None,
    filename: str | None,
    record_key: str | None,
    record_id: str | None,
    shift: str | None,
) -> Sequence[RawRecord] | None:
    """Возвращает строки в области станков, None означает недоступную границу страницы."""
    query = select(RawRecord).where(
        RawRecord.organization_id == org_id, RawRecord.source_id == source_id, RawRecord.schema == schema
    )
    if record_key:
        query = query.where(RawRecord.record_key == record_key)
    # Область и фильтры применяем до ограничения страницы, иначе чужие записи вытесняют доступные.
    query = query.where(payload_identifier("machine_id").in_(machines))
    if shift:
        query = query.where(payload_identifier("shift_id") == shift.strip())
    if record_id:
        query = query.where(payload_identifier("record_id") == record_id.strip())
    if batch_id is not None:
        query = query.where(RawRecord.batch_id == batch_id)
    if filename is not None:
        query = query.where(RawRecord.filename == filename)
    if cursor is not None:
        # Номера строк в разных CSV повторяются. Курсор обозначает последнюю видимую строку
        # в порядке (номер, id). После отзыва прав эта граница тоже становится недоступна.
        anchor = db.execute(
            query.with_only_columns(RawRecord.row_number, RawRecord.id).where(RawRecord.id == cursor)
        ).one_or_none()
        if anchor is None:
            return None
        query = query.where(tuple_(RawRecord.row_number, RawRecord.id) > (anchor.row_number, anchor.id))
    return db.scalars(query.order_by(RawRecord.row_number, RawRecord.id).limit(limit + 1)).all()


def source_batches(db: Session, source_id: str, *, committed_only: bool) -> Sequence[ImportBatch]:
    """Пакеты источника в порядке поступления с учётом статуса приёма."""
    query = select(ImportBatch).where(ImportBatch.source_id == source_id)
    if committed_only:
        query = query.where(ImportBatch.status == "committed")
    return db.scalars(query.order_by(ImportBatch.created_at.desc(), ImportBatch.id)).all()


def hashes_for_keys(db: Session, org_id: str, source_id: str, schema: str, keys: list[str]) -> Sequence[Row]:
    """Читает отпечатки только тех ключей, которые проверяются в текущей порции архива."""
    query = select(RawRecord.record_key, RawRecord.payload_hash).where(
        RawRecord.organization_id == org_id,
        RawRecord.source_id == source_id,
        RawRecord.schema == schema,
        RawRecord.record_key.in_(keys),
    )
    return db.execute(query).all()


def create_data_source(db: Session, *, organization_id: str, slug: str, title: str, kind: str) -> DataSource:
    """Создаёт изолированный источник прогона."""
    row = DataSource(
        organization_id=organization_id,
        slug=slug,
        title=title,
        kind=kind,
    )
    db.add(row)
    return row


def create_import_batch(
    db: Session,
    *,
    organization_id: str,
    source_id: str,
    status: str,
    checksum: str,
    created_by: str | None,
    report: dict,
) -> ImportBatch:
    """Создаёт пакет с результатом предпросмотра и контрольной суммой."""
    row = ImportBatch(
        organization_id=organization_id,
        source_id=source_id,
        status=status,
        checksum=checksum,
        created_by=created_by,
        report=report,
    )
    db.add(row)
    return row


def create_source_file(
    db: Session,
    *,
    batch_id: str,
    position: int | None,
    filename: str,
    schema: str,
    sha256: str,
    content_bytes: bytes | None,
) -> SourceFile:
    """Сохраняет оригинал CSV и его место в пакете."""
    row = SourceFile(
        batch_id=batch_id,
        position=position,
        filename=filename,
        schema=schema,
        sha256=sha256,
        content_bytes=content_bytes,
    )
    db.add(row)
    return row


def create_raw_record(
    db: Session,
    *,
    organization_id: str,
    source_id: str,
    batch_id: str | None,
    schema: str,
    record_key: str,
    filename: str,
    row_number: int,
    payload: dict,
    payload_hash: str,
    available_at: datetime | None = None,
    ingested_at: datetime | None = None,
    seq: int | None = None,
) -> RawRecord:
    """Сохраняет оригинал принятой строки, её ключ и происхождение."""
    row = RawRecord(
        organization_id=organization_id,
        source_id=source_id,
        batch_id=batch_id,
        schema=schema,
        record_key=record_key,
        filename=filename,
        row_number=row_number,
        payload=payload,
        payload_hash=payload_hash,
        available_at=available_at,
        ingested_at=ingested_at,
        seq=seq,
    )
    db.add(row)
    return row
