"""Чтение источников данных: источник организации по slug и граница его доступной истории.

Для прогона эмулятора видна только история до его виртуальных часов
(adr/0009-virtual-clock-no-future-leakage.md).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.db.crud import simulation as simulation_crud
from app.db.crud import sources as sources_crud
from app.db.models.sources import DataSource
from app.db.models.sources import payload_identifier as payload_identifier


def get_source(db: Session, ctx: OrgContext, slug: str, *, for_update: bool = False) -> DataSource:
    """Источник данных организации по slug; чужой или несуществующий — 404.

    Сам источник — метаданные: доступ к содержимому проверяется дальше по станку каждой смены или записи.
    """
    src = sources_crud.find_source(db, ctx.org.id, slug, for_update=for_update)
    if src is None:
        raise not_found("Источник не найден.")
    return src


def source_clock(db: Session, source_id: str) -> datetime | None:
    """Граница доступной истории источника.

    Для источника прогона эмулятора — его виртуальные часы (всё позже ещё «не произошло», ADR-0009);
    для импортированного источника границы нет — None.
    """
    run = simulation_crud.by_source(db, source_id)
    return run.virtual_now if run else None
