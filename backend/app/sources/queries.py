"""Чтение источников данных: источник организации по slug и граница его доступной истории.

Для прогона эмулятора видна только история до его виртуальных часов
(adr/0009-virtual-clock-no-future-leakage.md).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.db.models.simulation import SimulationRun
from app.db.models.sources import DataSource
from app.db.models.sources import payload_identifier as payload_identifier


def get_source(db: Session, ctx: OrgContext, slug: str, *, for_update: bool = False) -> DataSource:
    """Источник данных организации по slug; чужой или несуществующий — 404.

    Сам источник — метаданные: доступ к содержимому проверяется дальше по станку каждой смены или записи.
    """
    query = select(DataSource).where(DataSource.organization_id == ctx.org.id, DataSource.slug == slug)
    src = db.scalar(query.with_for_update() if for_update else query)
    if src is None:
        raise not_found("Источник не найден.")
    return src


def source_clock(db: Session, source_id: str) -> datetime | None:
    """Граница доступной истории источника.

    Для источника прогона эмулятора — его виртуальные часы (всё позже ещё «не произошло», ADR-0009);
    для импортированного источника границы нет — None.
    """
    run = db.scalar(select(SimulationRun).where(SimulationRun.source_id == source_id))
    return run.virtual_now if run else None
