"""Экраны смены: список смен источника, полный разбор смены (экран 01) и карточка эпизода замедления (экран 04).

Не считает A/P/Q/OEE, потери и минуты по причинам сам — только вызывает app.shifts.metrics
(spec/docs/calculations_and_data.md). События остановок, их свидетельства
и решения мастера берутся из app.investigations.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.errors import not_found
from app.core.timezone import iso, local_date
from app.db.crud import shifts as shifts_crud
from app.db.crud import sources as sources_crud
from app.db.crud.evidence import EvidenceWindows
from app.db.models.shifts import Cycle, Shift
from app.db.models.sources import DataSource
from app.db.types import utcnow
from app.investigations.events import event_permissions, event_rows
from app.investigations.evidence import interval_evidence
from app.investigations.review import ShiftReview
from app.reporting.schemas import AccountingSummary
from app.shifts import metrics
from app.shifts.cycle_modes import fit_cycle_modes
from app.shifts.intervals import cycle_window_error
from app.shifts.queries import ShiftObservations, shift_cycles, shift_events, shift_input, state_rows

# Окрестность эпизода на графике: столько времени до и после эпизода (в пределах смены и известной истории).
EPISODE_WINDOW_PAD = timedelta(minutes=10)


def _shift_summary(db: Session, shift: Shift, source: DataSource, review: ShiftReview) -> dict:
    """Строка списка смен: годные (шт), выполнение задания и OEE (доли 0..1), секунды без связи, события на проверке.

    Для неполной смены итоговые показатели равны None, а причины — в incomplete_reasons.
    """
    calc = metrics.compute(shift_input(db, shift, with_cycles=False))
    return {
        "id": shift.id,
        "external_id": shift.external_id,
        "machine": shift.machine.external_id,
        "product": shift.product,
        "source": source.slug,
        "start": iso(shift.start),
        "end": iso(shift.end),
        "date": local_date(shift.start),
        "complete": calc["complete"],
        "open": calc["open"],
        "incomplete_reasons": calc["incomplete_reasons"],
        "good": calc["good"],
        "target_good": shift.target_good,
        "fulfillment": calc["fulfillment"],
        "oee": calc["oee"],
        "no_signal_seconds": calc["no_signal_seconds"],
        "pending_events": review.pending_count,
    }


def list_shifts(
    db: Session, ctx: OrgContext, source: DataSource, machine: str | None = None, until: datetime | None = None
) -> list[dict]:
    """Смены источника по станкам, на которые у пользователя есть production.read, в порядке начала.

    machine — необязательный фильтр по external_id станка; until — только смены, закончившиеся
    не позже этого момента (отсечка прогноза: экран 07 показывает именно те смены, что видел прогноз).
    Смены станков вне области молча пропускаются: список не раскрывает их существование.
    """
    allowed = ctx.machines_with("production.read")
    if machine:
        allowed &= {machine}
    shifts = shifts_crud.visible_shifts(db, ctx.org.id, source.id, allowed, until)
    reviews = ShiftReview.for_shifts(db, [shift.id for shift in shifts])
    return [_shift_summary(db, shift, source, reviews[shift.id]) for shift in shifts]


def accounting_summary(inp: metrics.ShiftIn, calc: dict, events: list[dict], by_category: dict) -> AccountingSummary:
    """В учёт попадают только актуальные причины. Пересмотр возвращает их секунды в незавершённый разбор."""
    confirmed = {row["record_id"]: row["decision"]["category"] for row in events if row["review_status"] == "confirmed"}
    pending = len(events) - len(confirmed)
    if any(row["review_status"] == "needs_review" for row in events):
        by_category = metrics.downtime_by_category_seconds(inp, confirmed)
    if calc["open"]:
        readiness = "open"
    elif not calc["complete"]:
        readiness = "incomplete"
    elif pending or by_category["pending"]:
        readiness = "needs_review"
    else:
        readiness = "ready"
    return AccountingSummary(
        readiness=readiness,
        pending_events=pending,
        confirmed_counts=dict(Counter(confirmed.values())),
        downtime_by_category_seconds=by_category,
    )


def shift_accounting(db: Session, ctx: OrgContext, shift: Shift, inp: metrics.ShiftIn | None = None) -> dict:
    """Общий снимок факта и действующих решений. Для отдельного итога достаточно сводки ОТК и состояний."""
    if inp is None:
        inp = shift_input(db, shift, with_cycles=False)
    calc = metrics.compute(inp)
    source = sources_crud.get_data_source(db, shift.source_id)
    stops = shift_events(db, shift)
    events = event_rows(db, stops)
    window = metrics.Interval(inp.start, inp.horizon)
    for event, stop in zip(events, stops, strict=True):
        event["planned_stop_seconds"] = metrics.planned_stop_seconds(
            metrics.Interval(stop.start, stop.end), window, inp.breaks
        )
    by_category = metrics.downtime_by_category_seconds(
        inp, {row["record_id"]: row["decision"]["category"] for row in events if row["decision"]}
    )
    return {
        "context": {
            "organization": ctx.org.slug,
            "source": source.slug,
            "source_title": source.title,
            "machine": shift.machine.external_id,
            "shift": shift.external_id,
            "shift_id": shift.id,
            "product": shift.product,
            "date": local_date(shift.start),
            "start": iso(shift.start),
            "end": iso(shift.end),
            "timezone": get_settings().display_tz,
        },
        "as_of": iso(utcnow()),
        "status": "open" if inp.is_open else "completed",
        "metrics": {**calc, "live": _live_iso(calc["live"])},
        "events": events,
        "downtime_by_category_seconds": by_category,
        "accounting": accounting_summary(inp, calc, events, by_category),
        "permissions": event_permissions(ctx, shift.machine.external_id),
    }


def shift_analysis(db: Session, ctx: OrgContext, shift: Shift) -> dict:
    """Полный разбор смены (экран 01 «Обзор смены»): показатели, основания формулы, эпизоды замедления,
    состояния, циклы, события остановок и распределение простоя по причинам.

    Распределение простоя (секунды) строится по текущим решениям мастера; остановки без решения
    попадают в «на проверке», поэтому сумма всегда равна общему STOP (ADR-0006).
    Для идущей смены metrics.live — «живые» показатели за прошедшую часть.
    """
    inp = shift_input(db, shift)
    report = shift_accounting(db, ctx, shift, inp)
    episodes = metrics.slowdown_episodes(inp)
    evidence_ids = EvidenceWindows.interval_record_ids(db, shift.id, [(ep["start"], ep["end"]) for ep in episodes])
    return {
        **report,
        "basis": basis(report["metrics"]),
        "observed_period": metrics.observed_period(inp, report["metrics"]),
        "cycle_modes": fit_cycle_modes(inp),
        "episodes": [
            {
                **ep,
                "start": iso(ep["start"]),
                "end": iso(ep["end"]),
                "evidence_ids": ids,
            }
            for ep, ids in zip(episodes, evidence_ids, strict=True)
        ],
        "states": state_rows(inp.states, inp.horizon),
        "breaks": [{"start": iso(b.start), "end": iso(b.end)} for b in inp.breaks],
        "cycles": [cycle_row(c) for c in inp.cycles],
    }


def _live_iso(live: dict | None) -> dict | None:
    """Переводит моменты времени в «живых» показателях идущей смены в ISO; None — смена закрыта."""
    if live is None:
        return None
    return {**live, "as_of": iso(live["as_of"]), "current_state_since": iso(live["current_state_since"])}


def basis(c: dict) -> dict | None:
    """Основания коэффициентов OEE: числитель и знаменатель каждой составляющей с единицами.

    Вход — результат metrics.compute. Нужен, чтобы раскрыть формулу на экране и проверить число вручную.
    Для неполной смены оснований нет (None): итоговый OEE неизвестен, а не равен нулю.
    """
    if not c["complete"]:
        return None
    ideal_per_unit = c["ideal_seconds_per_unit"]  # tизд = идеальный цикл / число гнёзд, секунды на штуку
    return {
        "availability": {
            "formula": "A = Tработы / Tплан",
            "numerator_seconds": c["run_seconds"],
            "denominator_seconds": c["planned_seconds"],
        },
        "performance": {
            "formula": "P = Произведено × tизд / Tработы",
            "produced_units": c["produced"],
            "ideal_seconds_per_unit": ideal_per_unit,
            "run_seconds": c["run_seconds"],
        },
        "quality": {"formula": "Q = Годные / Произведено", "good_units": c["good"], "produced_units": c["produced"]},
        "oee": {
            "formula": "OEE = A × P × Q = Годные × tизд / Tплан",
            "good_units": c["good"],
            "ideal_seconds_per_unit": ideal_per_unit,
            "planned_seconds": c["planned_seconds"],
        },
    }


def cycle_row(cycle: Cycle | metrics.CycleIn) -> dict:
    """Единая запись цикла для ленты, обзора смены и карточки эпизода."""
    return {"no": cycle.cycle_no, "end": iso(cycle.end), "duration_s": cycle.duration_s, "produced": cycle.produced}


def episode_method(ideal_cycle_s: float) -> str:
    """Описание применённого детектора для списка и карточки."""
    threshold_pct = int(metrics.SLOW_THRESHOLD * 100)
    return f"Циклы подряд дольше идеального ({ideal_cycle_s:g} с) более чем на {threshold_pct}%; разрыв в циклах завершает эпизод."


def _detect_episodes(shift: Shift, cycles: list[metrics.CycleIn]) -> list[dict]:
    detector = metrics.SlowdownDetector(shift.start, shift.end, shift.ideal_cycle_s, shift.active_cavities)
    return detector.detect(cycles)


def list_episodes(db: Session, shift: Shift, start: datetime | None, end: datetime | None) -> dict:
    """Фильтр выбирает эпизод целиком, сохраняя номер, время и потери из полного разбора смены."""
    episodes = _detect_episodes(shift, shift_cycles(db, shift))
    return {
        "data": [
            {**ep, "start": iso(ep["start"]), "end": iso(ep["end"])}
            for ep in episodes
            if (start is None or ep["end"] > start) and (end is None or ep["start"] < end)
        ],
        "method": episode_method(shift.ideal_cycle_s),
    }


def episode_detail(db: Session, ctx: OrgContext, shift: Shift, index: int) -> dict:
    """Карточка эпизода замедления: циклы эпизода, окрестность для графика и свидетельства на интервале.

    index — номер эпизода в смене с 1; несуществующий — 404. Эпизод — серия подряд идущих циклов
    дольше идеального более чем на metrics.SLOW_THRESHOLD (доля); правило показывается в method.
    """
    cycles = shift_cycles(db, shift)
    episodes = _detect_episodes(shift, cycles)
    ep = next((x for x in episodes if x["index"] == index), None)
    if ep is None:
        raise not_found("Эпизод замедления не найден.")
    source = sources_crud.get_data_source(db, shift.source_id)
    machine_ext = shift.machine.external_id
    window_start = max(ep["start"] - EPISODE_WINDOW_PAD, shift.start)
    observations = ShiftObservations.read(db, shift, source)
    horizon = metrics.observation_horizon(shift.end, observations.states, observations.as_of)
    window_end = min(ep["end"] + EPISODE_WINDOW_PAD, horizon)
    editor_id = ctx.user.id if ctx.can("notes.revise_own", machine_ext) else None
    return {
        "context": {
            "shift_id": shift.id,
            "shift": shift.external_id,
            "machine": machine_ext,
            "product": shift.product,
            "active_cavities": shift.active_cavities,
            "ideal_cycle_s": shift.ideal_cycle_s,
            "date": local_date(shift.start),
            "source": source.slug,
            "source_title": source.title,
            "shift_start": iso(shift.start),
            "shift_end": iso(shift.end),
        },
        "episode": {**ep, "start": iso(ep["start"]), "end": iso(ep["end"])},
        "total": len(episodes),
        "prev": index - 1 if index > 1 else None,
        "next": index + 1 if index < len(episodes) else None,
        "method": episode_method(shift.ideal_cycle_s),
        "cycles": [cycle_row(c) for c in cycles if ep["first_cycle_no"] <= c.cycle_no <= ep["last_cycle_no"]],
        "window": {"start": iso(window_start), "end": iso(window_end)},
        # в окно попадают циклы, целиком лежащие внутри него (начало цикла = конец − длительность)
        "window_cycles": [
            cycle_row(c) for c in cycles if cycle_window_error(window_start, window_end, c.end, c.duration_s) is None
        ],
        "evidence": interval_evidence(db, shift.id, ep["start"], ep["end"], editor_id),
        "permissions": {
            "notes_create": ctx.can("notes.create", machine_ext),
            "raw_read": ctx.can("sources.raw.read", machine_ext),
        },
    }
