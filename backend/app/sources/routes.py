"""Маршруты источников: метаданные источников и пакетов, исходные строки, предпросмотр и принятие импорта CSV.

Здесь проверяются права на станки. За предпросмотр и запись пакета отвечает соседний модуль ingestion.py.
"""

from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from sqlalchemy import func, select, tuple_
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core import errors, timezone
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.models.sources import DataSource, ImportBatch, RawRecord
from app.db.session import get_db
from app.observability import log_event
from app.sources import ingestion
from app.sources import queries as source_queries

log = logging.getLogger(__name__)
router = APIRouter(prefix=API_PREFIX)

# Верхняя граница выборки исходных строк за один запрос; фильтры по смене и записи применяются в SQL
# до неё, чтобы граница не отрезала нужные строки (review.md, п. 7).
RAW_RECORDS_LIMIT = 5000


@router.get("/organizations/{org_slug}/sources")
def sources(ctx: OrgContext = Depends(org_context), db: Session = Depends(get_db)):
    """Источники и пакеты импорта (метаданные, без содержимого строк). Право sources.metadata.read."""
    if not ctx.can_any("sources.metadata.read"):
        raise forbidden("Нет доступа к источникам.")
    out = []
    for src in db.scalars(select(DataSource).where(DataSource.organization_id == ctx.org.id)):
        batches = db.scalars(
            select(ImportBatch).where(ImportBatch.source_id == src.id).order_by(ImportBatch.created_at.desc())
        ).all()
        out.append(
            {
                "slug": src.slug,
                "title": src.title,
                "kind": src.kind,
                "batches": [
                    {
                        "id": batch.id,
                        "status": batch.status,
                        "created_at": timezone.iso(batch.created_at),
                        "committed_at": timezone.iso(batch.committed_at),
                        "files": [file["filename"] for file in batch.report.get("files", [])],
                        "new_records": batch.report.get("new_records"),
                    }
                    for batch in batches
                ],
            }
        )
    return {"data": out}


def _payload_identifier(field: str):
    """При поиске используем очищенный идентификатор, в ответе сохраняем исходную ячейку."""
    # btrim без второго аргумента удаляет только пробел; CSV-парсер использует str.strip().
    whitespace = "\t\n\v\f\r \x1c\x1d\x1e\x1f\x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
    return func.btrim(RawRecord.payload[field].as_string(), whitespace)


@router.get("/organizations/{org_slug}/sources/{source}/records")
def raw_records(
    source: str,
    schema: str,
    limit: Annotated[int, Query(ge=1, le=RAW_RECORDS_LIMIT)] = RAW_RECORDS_LIMIT,
    cursor: Annotated[str | None, Query(min_length=1, max_length=36)] = None,
    batch_id: str | None = None,
    record_key: str | None = None,
    record_id: str | None = None,
    shift: str | None = None,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Исходные строки источника как пришли («Открыть в источнике»). Право sources.raw.read на станок строки."""
    src = source_queries.get_source(db, ctx, source)
    query = select(RawRecord).where(
        RawRecord.organization_id == ctx.org.id, RawRecord.source_id == src.id, RawRecord.schema == schema
    )
    if record_key:
        query = query.where(RawRecord.record_key == record_key)
    # Область и фильтры применяем до ограничения страницы, иначе чужие записи вытесняют доступные.
    query = query.where(_payload_identifier("machine_id").in_(ctx.machines_with("sources.raw.read")))
    if shift:
        query = query.where(_payload_identifier("shift_id") == shift.strip())
    if record_id:
        query = query.where(_payload_identifier("record_id") == record_id.strip())
    if batch_id is not None:
        query = query.where(RawRecord.batch_id == batch_id)
    if cursor is not None:
        # Номера строк в разных CSV повторяются. Курсор обозначает последнюю видимую строку
        # в порядке (номер, id). После отзыва прав эта граница тоже становится недоступна.
        anchor = db.execute(
            query.with_only_columns(RawRecord.row_number, RawRecord.id).where(RawRecord.id == cursor)
        ).one_or_none()
        if anchor is None:
            raise errors.not_found("Исходная запись не найдена.")
        query = query.where(tuple_(RawRecord.row_number, RawRecord.id) > (anchor.row_number, anchor.id))
    records = db.scalars(query.order_by(RawRecord.row_number, RawRecord.id).limit(limit + 1)).all()
    rows = []
    for rec in records[:limit]:
        rows.append(
            {
                "schema": rec.schema,
                "record_key": rec.record_key,
                "filename": rec.filename,
                "row": rec.row_number,
                "payload": rec.payload,
                "batch_id": rec.batch_id,
            }
        )
    # Конкретная запись вне области неотличима от несуществующей — тот же 404.
    if cursor is None and (record_id or record_key) and not rows:
        raise errors.not_found("Исходная запись не найдена.")
    return {"data": rows, "next_cursor": records[limit - 1].id if len(records) > limit else None}


def _source_not_import() -> HTTPException:
    return HTTPException(409, {"code": "source_not_import", "message": "Этот источник не принимает файлы CSV."})


def _require_import(ctx: OrgContext):
    """403, если у пользователя нет права импорта ни на один станок."""
    if not ctx.can_any("sources.import"):
        raise forbidden("Нет права на импорт.")


@router.post("/organizations/{org_slug}/imports/preview")
def import_preview(
    source: str = Form(...),
    files: list[UploadFile] = File(...),
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Предпросмотр импорта CSV: разбор и проверка без записи в аналитику. Право sources.import."""
    _require_import(ctx)
    src = source_queries.get_source(db, ctx, source)
    # FastAPI выполняет синхронный обработчик в пуле потоков, включая разбор CSV и запросы к БД.
    if any(len(f.filename or "") > 256 or "\x00" in (f.filename or "") for f in files):
        raise HTTPException(422, {"code": "invalid_filename", "message": "Проверьте имя файла (до 256 символов)."})
    payload = [(f.filename or "upload.csv", f.file.read()) for f in files]
    try:
        batch = ingestion.create_preview(
            db, ctx.org, src, payload, ctx.user.id, can_import=lambda machine: ctx.can("sources.import", machine)
        )
    except ingestion.SourceNotImport:
        raise _source_not_import() from None
    log_event(
        log,
        logging.INFO,
        "import.previewed",
        batch_id=batch.id,
        source_id=batch.source_id,
        can_commit=batch.report["can_commit"],
        new_records=batch.report["new_records"],
    )
    return {"batch_id": batch.id, "checksum": batch.checksum, "report": batch.report}


@router.post("/organizations/{org_slug}/imports/{batch_id}/commit")
def import_commit(
    org_slug: str,
    batch_id: str,
    request: Request,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Принятие пакета импорта после повторной проверки. Право sources.import на станок каждой строки пакета.

    Блокировку источника, перечитывание пакета и сверку с принятыми фактами делает
    ingestion.commit_import; права проверяются им под блокировкой — и для уже принятого пакета
    до выдачи сохранённого отчёта. replayed=True — этот вызов ничего не дописал. 409 — пакет
    отклонён (ошибки, конфликт ключа, устаревший предпросмотр), 404 — пакета нет в организации.
    """
    _require_import(ctx)

    def authorize(machines: set[str]) -> None:
        # Запрос мог ждать блокировку источника. За это время сессию, членство или назначение могли отозвать.
        active = refresh_org_context(request, db, org_slug)
        _require_import(active)
        for machine in sorted(machines):
            active.require("sources.import", machine)

    try:
        result = ingestion.commit_import(db, ctx.org, batch_id, authorize)
    except ingestion.SourceNotImport:
        raise _source_not_import() from None
    except ingestion.BatchNotFound:
        raise errors.not_found("Пакет импорта не найден.") from None
    except ingestion.ImportPreviewOutdated:
        log_event(log, logging.WARNING, "import.rejected", batch_id=batch_id, error_code="import_preview_outdated")
        raise HTTPException(
            409,
            {
                "code": "import_preview_outdated",
                "message": "Предпросмотр устарел. Загрузите файлы заново и проверьте новый отчёт.",
            },
        ) from None
    except ingestion.ImportError_ as e:
        log_event(log, logging.WARNING, "import.rejected", batch_id=batch_id, error_code="import_rejected")
        raise HTTPException(
            409,
            {"code": "import_rejected", "message": "Пакет не принят: есть ошибки или конфликты.", "details": str(e)},
        ) from None
    log_event(
        log,
        logging.INFO,
        "import.committed",
        batch_id=result.batch.id,
        source_id=result.batch.source_id,
        inserted=0 if result.replayed else result.report["new_records"],
        replayed=result.replayed,
    )
    return {"batch_id": result.batch.id, "status": "committed", "report": result.report, "replayed": result.replayed}
