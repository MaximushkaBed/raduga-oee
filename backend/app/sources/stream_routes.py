"""Приём оперативных событий из внешней системы в источник организации."""

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext, org_context, refresh_org_context
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.session import get_db
from app.sources import queries, streaming

router = APIRouter(prefix=API_PREFIX)


class StreamEvent(BaseModel):
    """Строка контроллера или шлюза. Числа принимаются и из JSON, и в текстовом формате CSV."""

    model_config = ConfigDict(strict=True, allow_inf_nan=False)
    type: str
    row: dict[str, str | int | float]


class StreamIn(BaseModel):
    """Одна отправка занимает одну транзакцию и блокирует остальные записи этого источника."""

    events: list[StreamEvent] = Field(max_length=500)


@router.post("/organizations/{org_slug}/streams/{source}/events")
def stream_events(
    org_slug: str,
    source: str,
    body: StreamIn,
    request: Request,
    ctx: OrgContext = Depends(org_context),
    db: Session = Depends(get_db),
):
    """Подтверждает новые события и повторы только после фиксации всей пачки."""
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
    try:
        for index, event in enumerate(body.events):
            machine = event.row.get("machine_id")
            if not isinstance(machine, str) or not machine.strip():
                raise streaming.StreamError(index, "required", "machine_id")
            active.require("sources.import", machine.strip())
        stats = streaming.ingest_events(db, active.org, src, [ev.model_dump() for ev in body.events])
        db.commit()
    except streaming.StreamError as exc:
        db.rollback()
        raise HTTPException(
            422, {"code": "event_rejected", "message": "Событие отклонено.", "details": exc.as_dict()}
        ) from None
    return stats
