"""Состав источника и предупреждения о потере связи для экрана 08."""

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.db.crud import shifts as shifts_crud
from app.db.models.sources import DataSource
from app.shifts import metrics
from app.shifts.queries import shift_input, state_rows
from app.sources.catalog import archive_catalog


def production_status(db: Session, ctx: OrgContext, source: DataSource) -> dict | None:
    """Подробности смен доступны в производственной области, исходные циклы для покрытия не нужны."""
    if not ctx.can_any("production.read"):
        return None
    totals, gap_shifts = shifts_crud.source_signal_gaps(db, source.id, ctx.machines_with("production.read"))
    warnings = []
    for shift in gap_shifts:
        history = shift_input(db, shift, with_cycles=False)
        result = metrics.compute(history)
        gaps = [s for s in history.states if s.state == "NO_SIGNAL" and s.start <= history.horizon]
        warnings.append(
            {
                "shift_id": shift.id,
                "shift": shift.external_id,
                "machine": shift.machine.external_id,
                "coverage": result["coverage"],
                "no_signal_seconds": result["no_signal_seconds"],
                "quality_scope": result["quality_scope"],
                "intervals": state_rows(gaps, history.horizon),
            }
        )
    return {"shift_count": totals[0], "machine_count": totals[1], "signal_warnings": warnings}


def source_detail(db: Session, ctx: OrgContext, source: DataSource) -> dict:
    """Соединить технический каталог и данные смен из одного снимка запроса."""
    return {
        "slug": source.slug,
        "title": source.title,
        "kind": source.kind,
        **archive_catalog(db, ctx, source),
        "production": production_status(db, ctx, source),
    }
