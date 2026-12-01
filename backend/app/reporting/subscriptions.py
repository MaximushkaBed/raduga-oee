"""Версии данных для SSE и ссылки на карточки, которые перечитывает экран."""

from dataclasses import dataclass
from urllib.parse import urlencode

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import API_PREFIX
from app.core.errors import forbidden
from app.db.crud import repairs
from app.db.crud.assessments import EventAssessments, assessment_queue_revision
from app.db.crud.proposals import queue_proposal_revision
from app.investigations.events import get_event, visible_queue_events
from app.reporting.schemas import StreamTarget
from app.shifts.queries import get_shift
from app.simulation.runs import get_run
from app.sources.queries import get_source


@dataclass(frozen=True)
class Snapshot:
    """Версия и ссылка в пределах одной подписки. Права проверяются при каждом чтении."""

    revision: int
    change_event: str
    href: str


def read_snapshot(db: Session, ctx: OrgContext, target: StreamTarget) -> Snapshot:
    """Те же проверки области, что у GET карточки. Для уведомления достаточно версии в БД."""
    base = f"{API_PREFIX}/organizations/{ctx.org.slug}"
    if target.queue_source is not None:
        if not ctx.can_any("production.read"):
            raise forbidden("Нет доступа к производственным данным.")
        source = get_source(db, ctx, target.queue_source)
        params = {"source": source.slug}
        if target.queue_shift:
            get_shift(db, ctx, target.queue_shift)
            params["shift"] = target.queue_shift
        if target.queue_date:
            params["date"] = target.queue_date.isoformat()
        events = visible_queue_events(ctx, source, target.queue_shift, target.queue_date)
        revision = queue_proposal_revision(db, events) + repairs.change_count(db, events)
        if source.kind in {"stream", "import"}:
            revision += assessment_queue_revision(db, events)
        return Snapshot(revision, "proposals.changed", f"{base}/events?{urlencode(params)}")
    if target.shift_id is not None:
        shift = get_shift(db, ctx, target.shift_id)
        return Snapshot(shift.telemetry_revision, "telemetry.changed", f"{base}/shifts/{shift.id}/analysis")
    if target.repair_event_id is not None:
        event = get_event(db, ctx, target.repair_event_id)
        return Snapshot(repairs.event_change_count(db, event.id), "repairs.changed", f"{base}/events/{event.id}")
    if target.event_id is not None:
        event = get_event(db, ctx, target.event_id)
        return Snapshot(
            EventAssessments(db, event.id).finished_count(), "assessment.finished", f"{base}/events/{event.id}"
        )
    run = get_run(db, ctx, target.run_id)
    return Snapshot(run.revision, "run.changed", f"{base}/runs/{run.id}")
