"""Состав принятых CSV и счётчики доступных строк для экрана источников."""

from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.timezone import iso
from app.db.models.sources import DataSource, ImportBatch, RawRecord
from app.sources.queries import payload_identifier


def visible_file_counts(db: Session, source: DataSource, machines: set[str]):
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


def _batch_entries(db: Session, ctx: OrgContext, source: DataSource, visible_rows, *, committed_only: bool):
    """Для смешанного пакета выдаём только имена и числа из разрешённых исходных строк."""
    scoped = defaultdict(list)
    for row in visible_rows:
        scoped[row.batch_id].append(row)
    scope = ctx.machines_with("sources.metadata.read")
    org_wide = ctx.can("sources.metadata.read")
    query = select(ImportBatch).where(ImportBatch.source_id == source.id)
    if committed_only:
        query = query.where(ImportBatch.status == "committed")
    for batch in db.scalars(query.order_by(ImportBatch.created_at.desc(), ImportBatch.id)):
        report = batch.report
        machines = report.get("machines")
        # В старых отчётах область всех строк неизвестна. Тогда применяем тот же
        # фильтр, что для смешанной поставки. Пустой набор станков не подтверждает доступ.
        full = org_wide or (machines and scope.issuperset(machines))
        if full:
            files = [(f.get("schema", "unknown"), f["filename"]) for f in report.get("files", [])]
            yield batch, files, report.get("new_records")
        elif batch.id in scoped:
            rows = scoped[batch.id]
            yield batch, [(r.schema, r.filename) for r in rows], sum(r.records for r in rows)


def archive_catalog(db: Session, ctx: OrgContext, source: DataSource) -> dict:
    """Тип файла берём из отчёта парсера, а количество записей — из принятых оригиналов."""
    raw_scope = ctx.machines_with("sources.raw.read")
    rows = visible_file_counts(db, source, raw_scope) if raw_scope else []
    can_read = ctx.can_any("sources.raw.read")
    by_file = {(row.batch_id, row.schema, row.filename): row.records for row in rows}
    counts = {}
    for row in rows:
        counts[row.schema] = counts.get(row.schema, 0) + row.records
    org_wide = ctx.can("sources.metadata.read")
    scoped_rows = []
    if not org_wide:
        meta_scope = ctx.machines_with("sources.metadata.read")
        scoped_rows = rows if meta_scope == raw_scope else visible_file_counts(db, source, meta_scope)
    files = []
    duplicates = 0
    has_batches = False
    all_raw = raw_scope == set(ctx.machine_area)
    for batch, entries, _ in _batch_entries(db, ctx, source, scoped_rows, committed_only=True):
        for schema, name in entries:
            files.append(
                {
                    "batch_id": batch.id,
                    "schema_type": schema,
                    "filename": name,
                    "readable_records": by_file.get((batch.id, schema, name), 0) if can_read else None,
                }
            )
            if all_raw:
                counts.setdefault(schema, 0)
        has_batches = True
        if org_wide and duplicates is not None:
            counts_report = batch.report.get("counts")
            if counts_report is None or any("duplicate" not in c for c in counts_report.values()):
                duplicates = None
            else:
                duplicates += sum(c["duplicate"] for c in counts_report.values())
    return {
        "files": files,
        "records_by_schema": counts if can_read else None,
        "duplicate_records": duplicates if has_batches and org_wide else None,
    }


def batch_summaries(db: Session, ctx: OrgContext, source: DataSource) -> list[dict]:
    """История пакетов с теми же ограничениями доступа, что в карточке источника."""
    rows = (
        []
        if ctx.can("sources.metadata.read")
        else visible_file_counts(db, source, ctx.machines_with("sources.metadata.read"))
    )
    return [
        {
            "id": batch.id,
            "status": batch.status,
            "created_at": iso(batch.created_at),
            "committed_at": iso(batch.committed_at),
            "files": [name for _, name in files],
            "new_records": count,
        }
        for batch, files, count in _batch_entries(db, ctx, source, rows, committed_only=False)
    ]
