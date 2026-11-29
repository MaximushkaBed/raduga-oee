"""Экраны смены: список смен источника, полный разбор смены (экран 01) и карточка эпизода замедления (экран 04).

Не считает A/P/Q/OEE, потери и минуты по причинам сам — только вызывает app.shifts.metrics
(spec/docs/calculations_and_data.md). События остановок, их свидетельства
и решения мастера берутся из app.investigations.
"""

from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import get_settings
from app.core.errors import not_found
from app.core.timezone import iso, local_date
from app.db.models.shifts import Cycle, Shift
from app.db.models.sources import DataSource
from app.db.types import utcnow
from app.investigations.decision_queries import pending_count
from app.investigations.events import event_permissions, event_row
from app.investigations.evidence import interval_evidence, interval_evidence_ids
from app.shifts import metrics
from app.shifts.intervals import cycle_window_error
from app.shifts.queries import shift_events, shift_input, state_rows

# Окрестность эпизода на графике: столько времени до и после эпизода (в пределах смены и известной истории).
EPISODE_WINDOW_PAD = timedelta(minutes=10)


def shift_summary(db: Session, shift: Shift, source: DataSource) -> dict:
    """Строка списка смен: годные (шт), выполнение задания и OEE (доли 0..1), секунды без связи, события на проверке.

    Для неполной смены итоговые показатели равны None, а причины — в incomplete_reasons.
    """
    calc = metrics.compute(shift_input(db, shift))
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
        "pending_events": pending_count(db, shift.id),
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
    query = (
        select(Shift)
        .where(Shift.organization_id == ctx.org.id, Shift.source_id == source.id)
        .order_by(Shift.start, Shift.external_id)
    )
    if until is not None:
        query = query.where(Shift.end <= until)
    out = []
    for shift in db.scalars(query):
        machine_ext = shift.machine.external_id
        if machine_ext not in allowed or (machine and machine_ext != machine):
            continue
        out.append(shift_summary(db, shift, source))
    return out


def shift_analysis(db: Session, ctx: OrgContext, shift: Shift) -> dict:
    """Полный разбор смены (экран 01 «Обзор смены»): показатели, основания формулы, эпизоды замедления,
    состояния, циклы, события остановок и распределение простоя по причинам.

    Распределение простоя (секунды) строится по текущим решениям мастера; остановки без решения
    попадают в «на проверке», поэтому сумма всегда равна общему STOP (ADR-0006).
    Для идущей смены metrics.live — «живые» показатели за прошедшую часть.
    """
    inp = shift_input(db, shift)
    calc = metrics.compute(inp)
    episodes = metrics.slowdown_episodes(inp)
    source = db.get(DataSource, shift.source_id)
    events = [event_row(db, ev) for ev in shift_events(db, shift)]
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
        "basis": basis(calc),
        "episodes": [
            {
                **ep,
                "start": iso(ep["start"]),
                "end": iso(ep["end"]),
                "evidence_ids": interval_evidence_ids(db, shift, ep["start"], ep["end"]),
            }
            for ep in episodes
        ],
        "states": state_rows(inp.states, inp.horizon),
        "breaks": [{"start": iso(b.start), "end": iso(b.end)} for b in inp.breaks],
        "cycles": [cycle_row(c) for c in inp.cycles],
        "events": events,
        "downtime_by_category_seconds": by_category,
        "permissions": event_permissions(ctx, shift.machine.external_id),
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


def list_episodes(db: Session, shift: Shift, start: datetime | None, end: datetime | None) -> dict:
    """Фильтр выбирает эпизод целиком, сохраняя номер, время и потери из полного разбора смены."""
    episodes = metrics.slowdown_episodes(shift_input(db, shift))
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
    inp = shift_input(db, shift)
    episodes = metrics.slowdown_episodes(inp)
    ep = next((x for x in episodes if x["index"] == index), None)
    if ep is None:
        raise not_found("Эпизод замедления не найден.")
    cycles = [c for c in inp.cycles if ep["first_cycle_no"] <= c.cycle_no <= ep["last_cycle_no"]]
    source = db.get(DataSource, shift.source_id)
    machine_ext = shift.machine.external_id
    window_start = max(ep["start"] - EPISODE_WINDOW_PAD, shift.start)
    window_end = min(ep["end"] + EPISODE_WINDOW_PAD, inp.horizon)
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
        "cycles": [cycle_row(c) for c in cycles],
        "window": {"start": iso(window_start), "end": iso(window_end)},
        # в окно попадают циклы, целиком лежащие внутри него (начало цикла = конец − длительность)
        "window_cycles": [
            cycle_row(c)
            for c in inp.cycles
            if cycle_window_error(window_start, window_end, c.end, c.duration_s) is None
        ],
        "evidence": interval_evidence(db, shift.id, ep["start"], ep["end"], editor_id),
        "permissions": {
            "notes_create": ctx.can("notes.create", machine_ext),
            "raw_read": ctx.can("sources.raw.read", machine_ext),
        },
    }
