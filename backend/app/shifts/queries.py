"""Чтение смены: доступ к смене, вход для расчёта показателей, интервалы состояний и закрытые остановки.

Нижний слой пакета shifts: его используют разбор остановок, прогоны, прогнозы и экраны смены.
Арифметика показателей — в app.shifts.metrics, здесь только сбор входа из БД
(spec/docs/calculations_and_data.md).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.models.investigations import StopEvent
from app.db.models.shifts import Cycle, PlannedBreak, QualitySummary, Shift, StateObservation
from app.shifts import metrics
from app.sources.queries import source_clock


def get_shift(db: Session, ctx: OrgContext, shift_id: str, permission: str = "production.read") -> Shift:
    """Смена по внутреннему id с проверкой права permission на её станок.

    Чужая организация, станок вне области и отсутствующая смена дают одинаковый 404 (ADR-0007).
    """
    shift = db.get(Shift, shift_id)
    if shift is None or shift.organization_id != ctx.org.id or not ctx.can(permission, shift.machine.external_id):
        raise not_found("Смена не найдена.")
    return shift


def latest_quality(db: Session, shift: Shift) -> QualitySummary | None:
    """Последняя версия сводки ОТК по смене; None — сводки ещё нет (итоговые показатели неизвестны)."""
    return db.scalar(
        select(QualitySummary)
        .where(QualitySummary.shift_id == shift.id)
        .order_by(QualitySummary.revision.desc())
        .limit(1)
    )


def state_rows(states, horizon: datetime) -> list[dict]:
    """Интервалы состояний станка для графика.

    Состояние без конца (поток ещё идёт) рисуется до границы известного horizon и помечается open=True:
    будущее не домысливается.
    """
    return [
        {
            "record_id": st.record_id,
            "start": iso(st.start),
            "end": iso(st.end or max(horizon, st.start)),
            "state": st.state,
            "open": st.end is None,
        }
        for st in states
    ]


def shift_input(db: Session, shift: Shift, with_cycles: bool = True) -> metrics.ShiftIn:
    """Собирает из БД вход для metrics.compute: состояния, перерывы, последнюю сводку ОТК и циклы.

    with_cycles=False — без циклов, когда нужны только время по состояниям и OEE (сводка ОТК задаёт
    количества), например в ответе на решение мастера. as_of — граница истории источника (source_clock).
    """
    states = db.scalars(
        select(StateObservation).where(StateObservation.shift_id == shift.id).order_by(StateObservation.start)
    ).all()
    breaks = db.scalars(select(PlannedBreak).where(PlannedBreak.shift_id == shift.id)).all()
    quality = latest_quality(db, shift)
    cycles = []
    if with_cycles:
        cycles = [
            metrics.CycleIn(c.cycle_no, c.end, c.duration_s, c.produced)
            for c in db.scalars(select(Cycle).where(Cycle.shift_id == shift.id).order_by(Cycle.cycle_no))
        ]
    return metrics.ShiftIn(
        start=shift.start,
        end=shift.end,
        planned_seconds=shift.planned_seconds,
        ideal_cycle_s=shift.ideal_cycle_s,
        active_cavities=shift.active_cavities,
        target_good=shift.target_good,
        states=[metrics.StateIn(st.record_id, st.start, st.end, st.state) for st in states],
        breaks=[metrics.Interval(b.start, b.end) for b in breaks],
        quality=metrics.QualityIn(quality.scope, quality.produced, quality.rejected) if quality else None,
        cycles=cycles,
        as_of=source_clock(db, shift.source_id),
    )


def shift_events(db: Session, shift: Shift) -> list[StopEvent]:
    """Закрытые остановки смены в порядке начала (открытая остановка событием ещё не стала, ADR-0008)."""
    return list(db.scalars(select(StopEvent).where(StopEvent.shift_id == shift.id).order_by(StopEvent.start)))
