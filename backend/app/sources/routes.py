"""Маршруты источников: метаданные источников и пакетов, исходные строки, предпросмотр и принятие импорта CSV.

Здесь проверяются права на станки. За предпросмотр и запись пакета отвечает соседний модуль ingestion.py.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core import errors, timezone
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.models.sources import DataSource, ImportBatch, RawRecord
from app.db.session import get_db
from app.sources import ingestion, parser
from app.sources import queries as source_queries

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


def _like_escape(value: str) -> str:
    """Экранирует спецсимволы LIKE (\\, %, _), чтобы значение из запроса искалось буквально."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


@router.get("/organizations/{org_slug}/sources/{source}/records")
def raw_records(
    source: str,
    schema: str,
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
    # Ключ записи — «станок|смена|…»: сужаем выборку в SQL, точная проверка полей payload — ниже.
    if shift:
        query = query.where(
            or_(
                RawRecord.record_key.like(f"%|{_like_escape(shift)}|%", escape="\\"),
                RawRecord.record_key.like(f"%|{_like_escape(shift)}", escape="\\"),
            )
        )
    if record_id:
        query = query.where(RawRecord.record_key.like(f"%|{_like_escape(record_id)}", escape="\\"))
    rows = []
    for rec in db.scalars(query.order_by(RawRecord.row_number).limit(RAW_RECORDS_LIMIT)):
        if record_id and rec.payload.get("record_id") != record_id:
            continue
        if shift and rec.payload.get("shift_id") != shift:
            continue
        if not ctx.can("sources.raw.read", rec.payload.get("machine_id")):
            continue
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
    if (record_id or record_key) and not rows:
        raise errors.not_found("Исходная запись не найдена.")
    return {"data": rows}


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
    payload = [(f.filename or "upload.csv", f.file.read()) for f in files]
    batch = ingestion.create_preview(db, ctx.org, src, payload, ctx.user.id)
    _check_import_scope(ctx, batch, parser.machine_ids(payload))
    return {"batch_id": batch.id, "checksum": batch.checksum, "report": batch.report}


def _check_import_scope(ctx: OrgContext, batch: ImportBatch, machines: set[str]):
    """Помечает в отчёте предпросмотра станки вне области импорта и запрещает принятие пакета.

    Проверяются станки всех строк, включая совпадающие с принятыми: commit проверяет то же множество
    и иначе ответил бы 403 на пакет, который preview разрешил. Ошибка показывается в отчёте, а не 403:
    пользователь видит, что мешает, и может убрать файл. Значение machine_id в ошибку не попадает.
    """
    for machine in sorted(machines):
        if not ctx.can("sources.import", machine):
            batch.report.setdefault("errors", []).append(
                {"filename": None, "row": None, "field": "machine_id", "code": "machine_outside_scope"}
            )
            batch.report["can_commit"] = False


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
    except ingestion.BatchNotFound:
        raise errors.not_found("Пакет импорта не найден.") from None
    except ingestion.ImportPreviewOutdated:
        raise HTTPException(
            409,
            {
                "code": "import_preview_outdated",
                "message": "Предпросмотр устарел. Загрузите файлы заново и проверьте новый отчёт.",
            },
        ) from None
    except ingestion.ImportError_ as e:
        raise HTTPException(
            409,
            {"code": "import_rejected", "message": "Пакет не принят: есть ошибки или конфликты.", "details": str(e)},
        ) from None
    return {"batch_id": result.batch.id, "status": "committed", "report": result.report, "replayed": result.replayed}
