"""Матрица корреляций показателей по сменам источника (раздел «Аналитика»).

Здесь только выборка смен и права: какие смены видит пользователь и какие из них полные.
Статистика и список показателей — в app.shifts.correlation, производственные числа — в app.shifts.metrics.
"""

from __future__ import annotations

import logging
from collections import Counter

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.observability import log_event
from app.shifts import correlation
from app.shifts.queries import shift_input

log = logging.getLogger(__name__)


def correlation_report(db: Session, ctx: OrgContext, source: DataSource, machine: str | None) -> dict:
    """Матрица по полным сменам источника на станках с production.read; machine — необязательный фильтр.

    Смены станков вне области пропускаются молча, как в списке смен: ответ не раскрывает их существование.
    Неполные смены не входят в матрицу и подсчитываются по кодам причин (одна смена может дать несколько).
    """
    allowed = ctx.machines_with("production.read")
    shifts = [
        shift
        for shift in db.scalars(
            select(Shift).where(Shift.organization_id == ctx.org.id, Shift.source_id == source.id).order_by(Shift.start)
        )
        if shift.machine.external_id in allowed
    ]
    # Список станков — до фильтра: интерфейс строит по нему выбор станка.
    machines = sorted({shift.machine.external_id for shift in shifts})
    if machine:
        shifts = [shift for shift in shifts if shift.machine.external_id == machine]

    rows: list[dict[str, float | None]] = []
    excluded = 0
    reasons: Counter[str] = Counter()
    for shift in shifts:
        features, why = correlation.shift_features(shift_input(db, shift))
        if features is None:
            excluded += 1
            reasons.update(why)
        else:
            rows.append(features)

    log_event(
        log,
        logging.INFO,
        "analytics.correlations",
        source_id=source.id,
        shifts_used=len(rows),
        shifts_excluded=excluded,
    )
    return {
        "source": source.slug,
        "machine": machine,
        "machines": machines,
        "method": "pearson",
        "min_shifts": correlation.MIN_SHIFTS,
        "shifts_used": len(rows),
        "shifts_excluded": excluded,
        "excluded_reasons": dict(sorted(reasons.items())),
        "metrics": [{"key": m.key, "title": m.title, "unit": m.unit} for m in correlation.METRICS],
        "cells": correlation.matrix(rows),
    }
