"""Прогоны эмулятора (ADR-0009): доступ, карточка прогона, лента событий и ход прогона по сценарию.

Только чтение: виртуальные часы двигает app.simulation.emulator, расписание сценария детерминированно
пересчитывает app.simulation.generator (ADR-0010). Для прогона видна только история до его часов
(adr/0009-virtual-clock-no-future-leakage.md).
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import not_found
from app.core.timezone import iso
from app.db.models.accounts import User
from app.db.models.shifts import Shift, StopEvent
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource, RawRecord
from app.shifts import metrics
from app.shifts.queries import shift_input
from app.simulation import generator
from app.simulation.emulator import SPEEDS, generator_version

# Подписи типов строк в ленте событий прогона.
FEED_TITLES = {
    "shifts": "Смена открыта, задание получено",
    "planned_breaks": "График перерыва",
    "state_changes": "Состояние станка",
    "state_ends": "Наблюдение состояния завершено",
    "messages": "Сообщение станка",
    "notes": "Запись мастера",
    "quality": "Сводка ОТК за смену",
    "shift_end": "Смена закрыта",
}
STATE_RU = {"RUN": "работа", "STOP": "остановка", "BREAK": "перерыв", "NO_SIGNAL": "нет связи"}

# Сколько последних строк (кроме циклов) показывать в ленте прогона.
FEED_LIMIT = 40

# Показатели, по которым воспроизведение S01 сверяется с исходной сменой (ADR-0008).
REPLAY_COMPARISON_KEYS = (
    "produced",
    "rejected",
    "good",
    "run_seconds",
    "stop_seconds",
    "availability",
    "performance",
    "quality",
    "oee",
    "shortfall",
)


def _feed_text(r: RawRecord) -> str:
    """Короткое описание строки потока для ленты прогона."""
    p = r.payload
    if r.schema == "shifts":
        return f"{p['product']}, задание {p['target_good']} годных, цикл {p['ideal_cycle_s']} с × {p['active_cavities']} гнезда"
    if r.schema == "state_changes":
        return f"→ {STATE_RU.get(p['state'], p['state'])} ({p['record_id']})"
    if r.schema == "messages":
        return p["message"]
    if r.schema == "notes":
        return p["comment"]
    if r.schema == "quality":
        return f"произведено {p['produced']}, брак {p['rejected']}"
    if r.schema == "planned_breaks":
        # ЧЧ:ММ из ISO-строки как она пришла (местное время источника), без пересчёта пояса
        return f"{p['start'][11:16]}–{p['end'][11:16]}"
    return ""


def get_run(db: Session, ctx: OrgContext, run_id: str) -> SimulationRun:
    """Прогон эмулятора с проверкой scenarios.read на его станок.

    Чужой, отсутствующий и недоступный по области прогон дают одинаковый 404 (ADR-0007).
    """
    run = db.get(SimulationRun, run_id)
    if run is None or run.organization_id != ctx.org.id:
        raise not_found("Прогон не найден.")
    if not ctx.can("scenarios.read", run_machine(db, run)):
        raise not_found("Прогон не найден.")
    return run


def run_machine(db: Session, run: SimulationRun) -> str:
    """external_id станка прогона: из условий сценария или из смены-шаблона воспроизведения."""
    if run.kind == "scenario":
        return db.get(ScenarioVersion, run.scenario_version_id).spec["machine_id"]
    return db.get(Shift, run.template_shift_id).machine.external_id


def _replay_comparison(db: Session, replay: Shift, template: Shift) -> dict:
    """Сверяет показатели и закрытые остановки. Один record_id обозначает одно исходное наблюдение STOP."""
    replay_calc = metrics.compute(shift_input(db, replay, with_cycles=False))
    template_calc = metrics.compute(shift_input(db, template, with_cycles=False))
    keys = {k: {"replay": replay_calc[k], "template": template_calc[k]} for k in REPLAY_COMPARISON_KEYS}

    stops = {replay.id: {}, template.id: {}}
    rows = db.execute(
        select(StopEvent.shift_id, StopEvent.state_record_id, StopEvent.start, StopEvent.end).where(
            StopEvent.shift_id.in_(stops)
        )
    )
    for shift_id, record_id, start, end in rows:
        stops[shift_id][record_id] = (start, end)

    actual, expected = stops[replay.id], stops[template.id]
    difference = None
    for record_id in sorted(actual.keys() | expected.keys()):
        if actual.get(record_id) != expected.get(record_id):
            difference = {"record_id": record_id}
            for side, window in (("replay", actual.get(record_id)), ("template", expected.get(record_id))):
                difference[side] = {"start": iso(window[0]), "end": iso(window[1])} if window else None
            break
    return {
        "keys": keys,
        "stop_events": {"replay": len(actual), "template": len(expected)},
        "first_stop_difference": difference,
        "identical": difference is None and all(v["replay"] == v["template"] for v in keys.values()),
    }


def run_dict(db: Session, ctx: OrgContext, run: SimulationRun, with_feed: bool = True) -> dict:
    """Карточка прогона: статус, скорость, виртуальные часы и прогресс (доля 0..1), владелец.

    with_feed=True добавляет счётчики принятых строк по схемам, последние строки ленты, последний цикл и,
    для завершённого воспроизведения, сверку итогов с исходной сменой (identical=True — совпали все показатели).
    can_control — управлять прогоном может только его владелец с правом runs.control_own.
    """
    tpl = db.get(Shift, run.template_shift_id) if run.template_shift_id else None
    src = db.get(DataSource, run.source_id)
    replay_shift = db.scalar(select(Shift).where(Shift.source_id == src.id).order_by(Shift.start.desc()).limit(1))
    total_seconds = (run.virtual_end - run.virtual_start).total_seconds()
    elapsed_seconds = (run.virtual_now - run.virtual_start).total_seconds()
    machine = run_machine(db, run)
    out = {
        "id": run.id,
        "status": run.status,
        "speed": run.speed,
        "speeds": list(SPEEDS),
        "engine_version": run.engine_version,
        "virtual_start": iso(run.virtual_start),
        "virtual_end": iso(run.virtual_end),
        "virtual_now": iso(run.virtual_now),
        "progress": elapsed_seconds / total_seconds if total_seconds else 1.0,
        "events_delivered": run.cursor,
        "events_total": run.events_total,
        "source": {"slug": src.slug, "title": src.title},
        "kind": run.kind,
        "machine": machine,
        "template": {
            "shift_id": tpl.id,
            "shift": tpl.external_id,
            "machine": tpl.machine.external_id,
            "source": db.get(DataSource, tpl.source_id).slug,
        }
        if tpl
        else None,
        "scenario": _scenario_info(db, run) if run.kind == "scenario" else None,
        "replay_shift_id": replay_shift.id if replay_shift else None,
        "owner": db.get(User, run.created_by).display_name,
        "can_control": run.created_by == ctx.user.id and ctx.can("runs.control_own", machine),
        "created_at": iso(run.created_at),
        "finished_at": iso(run.finished_at),
        "error": run.error,
    }
    if with_feed:
        counts = dict(
            db.execute(
                select(RawRecord.schema, func.count()).where(RawRecord.source_id == src.id).group_by(RawRecord.schema)
            ).all()
        )
        # Циклов тысячи — в ленте они заслонили бы редкие события; последний цикл отдаётся отдельно.
        rows = db.scalars(
            select(RawRecord)
            .where(RawRecord.source_id == src.id, RawRecord.schema != "cycles")
            .order_by(RawRecord.seq.desc())
            .limit(FEED_LIMIT)
        ).all()
        last_cycle = db.scalar(
            select(RawRecord)
            .where(RawRecord.source_id == src.id, RawRecord.schema == "cycles")
            .order_by(RawRecord.seq.desc())
            .limit(1)
        )
        out["counts"] = counts
        out["feed"] = [
            {
                "seq": rec.seq,
                "type": rec.schema,
                "title": FEED_TITLES.get(rec.schema, rec.schema),
                "text": _feed_text(rec),
                "available_at": iso(rec.available_at),
                "record_id": rec.payload.get("record_id"),
            }
            for rec in rows
        ]
        out["last_cycle"] = (
            {
                "no": int(last_cycle.payload["cycle_no"]),
                "end": last_cycle.payload["end"],
                "duration_s": float(last_cycle.payload["duration_s"]),
                "produced": int(last_cycle.payload["produced"]),
            }
            if last_cycle
            else None
        )
        if run.kind == "replay" and run.status == "completed" and replay_shift is not None:
            out["comparison"] = _replay_comparison(db, replay_shift, tpl)
    return out


def _scenario_info(db: Session, run: SimulationRun) -> dict:
    """Условия и ход прогона по сценарию: версия условий, seed, сколько дней прошло, ближайшая смена.

    Расписание пересчитывается генератором из тех же условий и даты начала — оно детерминировано (ADR-0010).
    """
    ver = db.get(ScenarioVersion, run.scenario_version_id)
    plans = generator.schedule(ver.spec, run.start_date)
    done = sum(1 for p in plans if p.end <= run.virtual_now)
    current = next((p for p in plans if p.end > run.virtual_now), None)
    return {
        "version_id": ver.id,
        "draft_id": ver.draft_id,
        "version": ver.version,
        "name": ver.spec["name"],
        "spec": ver.spec,
        "description": ver.description,
        "effects_origin": ver.effects_origin,
        "seed": run.seed,
        "start_date": run.start_date,
        "generator_version": generator_version(run.engine_version),
        "days_total": len(plans),
        "days_done": done,
        "day_now": min(done + 1, len(plans)),
        "next_shift": {"shift": current.shift_id, "start": iso(current.start), "end": iso(current.end)}
        if current
        else None,
    }
