"""Приём оперативных событий из внешней системы в источник организации."""

import logging

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.accounts.dependencies import org_context, refresh_org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.crud.assessments import AssessmentWindow
from app.db.session import get_db
from app.investigations import assessments
from app.observability import log_event
from app.sources import queries, streaming
from app.sources.schemas import StreamIn

log = logging.getLogger(__name__)
router = APIRouter(prefix=API_PREFIX)


@router.post("/organizations/{org_slug}/streams/{source}/events")
def stream_events(
    org_slug: str,
    source: str,
    body: StreamIn,
    request: Request,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Подтверждает новые события и повторы только после фиксации всей пачки.

    Когда закрылась остановка или приняты её свидетельства, сервер может поставить первичный
    разбор в очередь в той же транзакции. Для этого нужны настроенная модель, включённый авторазбор
    и права отправителя на просмотр производства и запрос ИИ для станка. Результат доступен
    в карточке остановки. Повтор доставки сохраняет прежнюю оценку и обычные счётчики приёма.
    """
    if not ctx.can_any("sources.import"):
        raise forbidden("Нет доступа к приёму данных.")
    # Под одной блокировкой читаем исходные ключи и последний seq. Повтор после потерянного ответа
    # увидит зафиксированный пакет, даже если запросы пришли одновременно с разных шлюзов.
    src = queries.get_source(db, ctx, source, for_update=True)
    if src.kind != "stream":
        raise HTTPException(409, {"code": "source_not_stream", "message": "Этот источник не принимает поток событий."})
    active = refresh_org_context(request, db, org_slug)
    if not active.can_any("sources.import"):
        raise forbidden("Нет доступа к приёму данных.")
    source_id = src.id
    try:
        machine_ids = set()
        for index, event in enumerate(body.events):
            machine = event.row.get("machine_id")
            if not isinstance(machine, str) or not machine.strip():
                raise streaming.StreamError(index, "required", "machine_id")
            active.require("sources.import", machine.strip())
            machine_ids.add(machine.strip())

        def refresh_after_stop_locks() -> OrgContext:
            # Ожидание ручного решения задерживает фиксацию всей пачки, включая записи остальных станков.
            current = refresh_org_context(request, db, org_slug)
            for machine_id in machine_ids:
                current.require("sources.import", machine_id)
            return current

        assessment_windows: set[AssessmentWindow] = set()
        stats = streaming.ingest_events(
            db, active.org, src, [ev.model_dump() for ev in body.events], assessment_windows=assessment_windows
        )
        queued = assessments.enqueue_stream_assessments(
            db, active, source_id, assessment_windows, refresh_after_stop_locks
        )
        db.commit()
    except streaming.StreamError as exc:
        db.rollback()
        log_event(
            log,
            logging.WARNING,
            "stream.rejected",
            source_id=source_id,
            size=len(body.events),
            index=exc.index,
            error_code=exc.code,
        )
        raise HTTPException(
            422, {"code": "event_rejected", "message": "Событие отклонено.", "details": exc.as_dict()}
        ) from None
    log_event(
        log,
        logging.INFO,
        "stream.accepted",
        source_id=source_id,
        accepted=stats["accepted"],
        duplicate=stats["duplicate"],
    )
    for assessment in queued:
        log_event(
            log,
            logging.INFO,
            "assessment.stream_queued",
            source_id=source_id,
            event_id=assessment.event_id,
            assessment_id=assessment.id,
        )
    return stats
