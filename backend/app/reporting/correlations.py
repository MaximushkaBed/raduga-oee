"""Матрица корреляций показателей по сменам источника (раздел «Аналитика»).

Здесь только выборка смен и права: какие смены видит пользователь и какие из них полные.
Статистика и список показателей — в app.shifts.correlation, производственные числа — в app.shifts.metrics.
"""

from __future__ import annotations

import logging
from collections import Counter
from dataclasses import dataclass, field

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.timezone import local_date
from app.db.crud import shifts as shifts_crud
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.observability import log_event
from app.reporting.schemas import CorrelationShift
from app.shifts import correlation
from app.shifts.queries import shift_input

log = logging.getLogger(__name__)


@dataclass
class CorrelationSample:
    """Полные наблюдения и пропуски одного отчёта, собранные за одно чтение смен."""

    include_shifts: bool = False
    rows: list[dict[str, float | None]] = field(default_factory=list, init=False)
    shifts: list[CorrelationShift] = field(default_factory=list, init=False)
    excluded: int = field(default=0, init=False)
    reasons: Counter[str] = field(default_factory=Counter, init=False)

    def add(self, shift: Shift, values: dict[str, float | None] | None, reasons: list[str]) -> None:
        """Регистрирует смену один раз. В матрицу и расшифровку попадают одни и те же значения."""
        if values is None:
            self.excluded += 1
            self.reasons.update(reasons)
        else:
            self.rows.append(values)
        if self.include_shifts:
            self.shifts.append(
                CorrelationShift(
                    shift_id=shift.id,
                    shift=shift.external_id,
                    machine=shift.machine.external_id,
                    date=local_date(shift.start),
                    values=values,
                    excluded_reasons=reasons,
                )
            )


def correlation_report(
    db: Session, ctx: OrgContext, source: DataSource, machine: str | None, *, include_shifts: bool = False
) -> dict:
    """Матрица по полным сменам источника на станках с production.read; machine — необязательный фильтр.

    Смены станков вне области пропускаются молча, как в списке смен: ответ не раскрывает их существование.
    Неполные смены не входят в матрицу и подсчитываются по кодам причин (одна смена может дать несколько).
    """
    allowed = ctx.machines_with("production.read")
    shifts = shifts_crud.visible_shifts(db, ctx.org.id, source.id, allowed)
    # Список станков — до фильтра: интерфейс строит по нему выбор станка.
    machines = sorted({shift.machine.external_id for shift in shifts})
    if machine:
        shifts = [shift for shift in shifts if shift.machine.external_id == machine]

    sample = CorrelationSample(include_shifts)
    for shift in shifts:
        values, reasons = correlation.shift_features(shift_input(db, shift))
        sample.add(shift, values, reasons)

    log_event(
        log,
        logging.INFO,
        "analytics.correlations",
        source_id=source.id,
        shifts_used=len(sample.rows),
        shifts_excluded=sample.excluded,
    )
    return {
        "source": source.slug,
        "machine": machine,
        "machines": machines,
        "method": "pearson",
        "min_shifts": correlation.MIN_SHIFTS,
        "shifts_used": len(sample.rows),
        "shifts_excluded": sample.excluded,
        "excluded_reasons": dict(sorted(sample.reasons.items())),
        "metrics": [{"key": m.key, "title": m.title, "unit": m.unit} for m in correlation.METRICS],
        "shifts": sample.shifts if include_shifts else None,
        "cells": correlation.matrix(sample.rows),
    }
