"""Чтение смены: доступ к смене, вход для расчёта показателей, интервалы состояний и закрытые остановки.

Нижний слой пакета shifts: его используют разбор остановок, прогоны, прогнозы и экраны смены.
Арифметика показателей — в app.shifts.metrics, здесь только сбор входа из БД
(spec/docs/calculations_and_data.md).
"""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.crud import shifts as shifts_crud
from app.db.crud import sources as sources_crud
from app.db.crud.shifts import cycle_page_rows as cycle_page_rows
from app.db.crud.shifts import latest_quality as latest_quality
from app.db.crud.shifts import shift_events as shift_events
from app.db.models.shifts import (
    PlannedBreak,
    QualitySummary,
    Shift,
    StateObservation,
)
from app.db.models.sources import DataSource
from app.shifts import metrics
from app.sources.queries import source_clock


def get_shift(db: Session, ctx: OrgContext, shift_id: str, permission: str = "production.read") -> Shift:
    """Смена по внутреннему id с проверкой права permission на её станок.

    Чужая организация, станок вне области и отсутствующая смена дают одинаковый 404 (ADR-0007).
    """
    shift = shifts_crud.get_shift(db, shift_id)
    if shift is None or shift.organization_id != ctx.org.id or not ctx.can(permission, shift.machine.external_id):
        raise not_found("Смена не найдена.")
    return shift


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


def _stream_horizon(db: Session, shift: Shift, states: Sequence[StateObservation]) -> tuple[datetime, bool]:
    """Граница смены внешнего станка определяется фактическими сообщениями в его собственном времени.

    Объявление расписания не закрывает смену. После shift_end поздние факты относятся к закрытой
    смене. Время доставки и заранее известный конец перерыва не двигают ленту вперёд.
    """
    closed = shifts_crud.shift_end_record(db, shift.source_id, f"{shift.machine.external_id}|{shift.external_id}")
    if closed:
        return shift.end, False
    times = shifts_crud.observation_end_times(db, shift.id)
    return max([shift.start, *(s.end or s.start for s in states), *(t for t in times if t is not None)]), True


@dataclass(frozen=True, slots=True)
class ShiftObservations:
    """Лента состояний смены и граница времени её источника для графика и расчёта показателей."""

    states: list[metrics.StateIn]
    as_of: datetime | None
    awaiting_shift_end: bool

    @classmethod
    def read(cls, db: Session, shift: Shift, source: DataSource) -> ShiftObservations:
        """Для потока учитывает факты станка, для прогона — виртуальные часы."""
        rows = shifts_crud.states_for_shift(db, shift.id)
        states = [metrics.StateIn(st.record_id, st.start, st.end, st.state) for st in rows]
        if source.kind == "stream":
            as_of, awaiting = _stream_horizon(db, shift, rows)
            return cls(states, as_of, awaiting)
        as_of = source_clock(db, shift.source_id) if source.kind in {"replay", "simulation"} else None
        return cls(states, as_of, False)


def shift_cycles(db: Session, shift: Shift) -> list[metrics.CycleIn]:
    """Опубликованные циклы одной смены для предметных расчётов, включая доступную часть прогона."""
    return [
        metrics.CycleIn(c.cycle_no, c.end, c.duration_s, c.produced) for c in shifts_crud.cycles_for_shift(db, shift.id)
    ]


def shift_input(db: Session, shift: Shift, with_cycles: bool = True) -> metrics.ShiftIn:
    """Собирает из БД вход для metrics.compute: состояния, перерывы, последнюю сводку ОТК и циклы.

    with_cycles=False — без циклов, когда нужны только время по состояниям и OEE (сводка ОТК задаёт
    количества), например в ответе на решение мастера. as_of берётся из часов прогона или фактических наблюдений внешнего станка.
    """
    breaks = shifts_crud.breaks_for_shift(db, shift.id)
    quality = latest_quality(db, shift)
    cycles = shift_cycles(db, shift) if with_cycles else []
    # Зафиксированные после чтения циклов часы не отстают от уже выбранных фактов прогона.
    source = sources_crud.get_data_source(db, shift.source_id)
    observations = ShiftObservations.read(db, shift, source)
    return _input_from_rows(shift, observations, breaks, quality, cycles, with_cycles)


def archive_inputs(db: Session, shifts: Sequence[Shift]) -> Iterator[tuple[Shift, metrics.ShiftIn]]:
    """Собирает факты импортированных смен без чтения отдельных циклов и обращения к БД в цикле."""
    if not shifts:
        return
    states, breaks, summaries = shifts_crud.archive_observations(db, [s.id for s in shifts])
    by_shift = defaultdict(list)
    for st in states:
        by_shift[st.shift_id].append(metrics.StateIn(st.record_id, st.start, st.end, st.state))
    pauses = defaultdict(list)
    for pause in breaks:
        pauses[pause.shift_id].append(pause)
    quality = {q.shift_id: q for q in summaries}
    for shift in shifts:
        observations = ShiftObservations(by_shift[shift.id], None, False)
        yield shift, _input_from_rows(shift, observations, pauses[shift.id], quality.get(shift.id), [], False)


def _input_from_rows(
    shift: Shift,
    observations: ShiftObservations,
    breaks: Sequence[PlannedBreak],
    quality: QualitySummary | None,
    cycles: list[metrics.CycleIn],
    with_cycles: bool,
) -> metrics.ShiftIn:
    return metrics.ShiftIn(
        start=shift.start,
        end=shift.end,
        planned_seconds=shift.planned_seconds,
        ideal_cycle_s=shift.ideal_cycle_s,
        active_cavities=shift.active_cavities,
        target_good=shift.target_good,
        states=observations.states,
        breaks=[metrics.Interval(b.start, b.end) for b in breaks],
        quality=metrics.QualityIn(quality.scope, quality.produced, quality.rejected) if quality else None,
        cycles=cycles,
        cycles_loaded=with_cycles,
        as_of=observations.as_of,
        awaiting_shift_end=observations.awaiting_shift_end,
    )
