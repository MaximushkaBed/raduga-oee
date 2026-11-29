"""Версии данных для SSE и ссылки на карточки, которые перечитывает экран."""

from dataclasses import dataclass

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import API_PREFIX
from app.investigations.assessments import finished_assessment_count
from app.investigations.events import get_event
from app.reporting.schemas import StreamTarget
from app.shifts.queries import get_shift
from app.simulation.runs import get_run


@dataclass(frozen=True)
class Snapshot:
    """Версия и ссылка в пределах одной подписки. Права проверяются при каждом чтении."""

    revision: int
    change_event: str
    href: str


def read_snapshot(db: Session, ctx: OrgContext, target: StreamTarget) -> Snapshot:
    """Те же проверки области, что у GET карточки. Для уведомления достаточно версии в БД."""
    base = f"{API_PREFIX}/organizations/{ctx.org.slug}"
    if target.shift_id is not None:
        shift = get_shift(db, ctx, target.shift_id)
        return Snapshot(shift.telemetry_revision, "telemetry.changed", f"{base}/shifts/{shift.id}/analysis")
    if target.event_id is not None:
        event = get_event(db, ctx, target.event_id)
        return Snapshot(finished_assessment_count(db, event.id), "assessment.finished", f"{base}/events/{event.id}")
    run = get_run(db, ctx, target.run_id)
    return Snapshot(run.revision, "run.changed", f"{base}/runs/{run.id}")
