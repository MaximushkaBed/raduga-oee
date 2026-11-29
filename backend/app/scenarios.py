"""Сценарии: черновик → (ИИ) условия → проверка → неизменяемая версия → прогон; расчёт «без замедлений».

ИИ формирует только ограниченный набор эффектов ScenarioSpecV1 по описанию. Валидатор проверяет значения
и связи (график, норматив станка, физическую ёмкость, права). Неверные условия блокируют запуск, черновик
сохраняется. Без подключённой модели условия задаются вручную — это не выдаётся за ответ ИИ.
"""

from __future__ import annotations

import json
import random
from datetime import date

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import ai, emulator, metrics
from . import models as m
from .auth import OrgContext
from .config import REPO_DIR
from .db import utcnow

DEFAULT_EFFECTS = {"cycle_multiplier_end": 1.0, "reject_rate": 0.05, "raw_material_delays": False, "signal_gaps": False}
SCHEDULE_PRESETS = {
    "day": {
        "shifts_per_day": 1,
        "start_local": "08:00",
        "duration_minutes": 480,
        "break_offset_minutes": 230,
        "break_minutes": 30,
    },
}


def _err(status: int, code: str, message: str, details: dict | None = None):
    return HTTPException(status, {"code": code, "message": message, "details": details or {}})


def schema() -> dict:
    return json.loads((REPO_DIR / "spec" / "contracts" / "scenario.schema.json").read_text(encoding="utf-8"))


def machine_baseline(db: Session, ctx: OrgContext, machine_ext: str) -> dict:
    """Действующий норматив станка — из его последней импортированной смены (снимок, не правка истории)."""
    mc = db.scalar(
        select(m.Machine).where(m.Machine.organization_id == ctx.org.id, m.Machine.external_id == machine_ext)
    )
    if mc is None or not ctx.can("scenarios.read", machine_ext):
        raise _err(404, "not_found", "Станок не найден.")
    sh = db.scalar(
        select(m.Shift)
        .join(m.DataSource, m.DataSource.id == m.Shift.source_id)
        .where(m.Shift.machine_id == mc.id, m.DataSource.kind == "import")
        .order_by(m.Shift.start.desc())
        .limit(1)
    )
    if sh is None:
        return {
            "machine_id": machine_ext,
            "ideal_cycle_s": None,
            "active_cavities": None,
            "target_good": None,
            "product": None,
            "from_shift": None,
        }
    return {
        "machine_id": machine_ext,
        "ideal_cycle_s": sh.ideal_cycle_s,
        "active_cavities": sh.active_cavities,
        "target_good": sh.target_good,
        "product": sh.product,
        "from_shift": sh.external_id,
        "from_date": sh.start.date().isoformat(),
    }


# ---------------------------------------------------------------- проверка условий


def validate(db: Session, ctx: OrgContext, spec: dict) -> dict:
    errors: list[dict] = []
    warnings: list[dict] = []

    def err(field, message):
        errors.append({"field": field, "message": message})

    req = ["name", "machine_id", "duration_days", "timezone", "schedule", "baseline", "effects"]
    extra = set(spec) - set(req)
    if extra:
        err(",".join(sorted(extra)), "Лишние поля условий.")
    for k in req:
        if k not in spec:
            err(k, "Поле обязательно.")
    if errors:
        return {"ok": False, "errors": errors, "warnings": warnings}

    name = spec["name"]
    if not isinstance(name, str) or not (1 <= len(name.strip()) <= 120):
        err("name", "Название: от 1 до 120 символов.")
    if spec["timezone"] != "Asia/Almaty":
        err("timezone", "Часовой пояс данных — Asia/Almaty.")
    d = spec["duration_days"]
    if not isinstance(d, int) or isinstance(d, bool) or not (1 <= d <= 90):
        err("duration_days", "Длительность: от 1 до 90 дней.")

    sch = spec["schedule"] if isinstance(spec["schedule"], dict) else {}
    try:
        if sch.get("shifts_per_day") != 1:
            err("schedule.shifts_per_day", "Поддерживается одна смена в день.")
        hh, mm = map(int, str(sch["start_local"]).split(":"))
        if not (0 <= hh < 24 and 0 <= mm < 60):
            raise ValueError
        dur, bo, bl = int(sch["duration_minutes"]), int(sch["break_offset_minutes"]), int(sch["break_minutes"])
        if not (60 <= dur <= 1440):
            err("schedule.duration_minutes", "Длительность смены: от 60 до 1440 минут.")
        if hh * 60 + mm + dur > 1440:
            err("schedule.duration_minutes", "Смена должна закончиться до полуночи того же дня.")
        if bo < 0 or bl < 0 or bo + bl > dur:
            err("schedule.break_offset_minutes", "Перерыв должен лежать внутри смены.")
        if dur - bl <= 0:
            err("schedule.break_minutes", "После перерыва не остаётся планового времени.")
    except (KeyError, ValueError, TypeError):
        err("schedule", "График задан неверно: начало ЧЧ:ММ, длительность и перерыв — целые минуты.")
        dur = bl = 0

    base = spec["baseline"] if isinstance(spec["baseline"], dict) else {}
    try:
        ideal, cav, target = float(base["ideal_cycle_s"]), int(base["active_cavities"]), int(base["target_good"])
        if ideal <= 0:
            err("baseline.ideal_cycle_s", "Идеальный цикл должен быть больше нуля.")
        if cav < 1:
            err("baseline.active_cavities", "Хотя бы одно гнездо.")
        if target < 0:
            err("baseline.target_good", "Задание не может быть отрицательным.")
        if ideal > 0 and cav >= 1 and dur:
            capacity = int((dur - bl) * 60 / (ideal / cav))
            if target > capacity:
                err("baseline.target_good", f"Задание {target} шт больше теоретического максимума смены {capacity} шт.")
    except (KeyError, ValueError, TypeError):
        err("baseline", "Норматив задан неверно.")

    eff = spec["effects"] if isinstance(spec["effects"], dict) else {}
    try:
        cm, rr = float(eff["cycle_multiplier_end"]), float(eff["reject_rate"])
        if not (1 <= cm <= 4):
            err("effects.cycle_multiplier_end", "Рост цикла к концу сценария: от ×1 до ×4.")
        if not (0 <= rr <= 1):
            err("effects.reject_rate", "Доля брака: от 0 до 1.")
        elif rr > 0.5:
            warnings.append(
                {"field": "effects.reject_rate", "message": "Брак больше 50% — проверьте, это ли имелось в виду."}
            )
        if not isinstance(eff["raw_material_delays"], bool) or not isinstance(eff["signal_gaps"], bool):
            err("effects", "Задержки сырья и пропуски связи — да/нет.")
    except (KeyError, ValueError, TypeError):
        err("effects", "Условия эффектов заданы неверно.")

    mx = spec["machine_id"]
    mc = db.scalar(select(m.Machine).where(m.Machine.organization_id == ctx.org.id, m.Machine.external_id == mx))
    if mc is None or not ctx.can("scenarios.read", mx):
        err("machine_id", "Станок не найден.")
    elif not ctx.can("scenarios.create", mx):
        err("machine_id", "Нет права создавать сценарии для этого станка.")
    else:
        bl_ = machine_baseline(db, ctx, mx)
        if bl_["ideal_cycle_s"] is not None and (
            base.get("ideal_cycle_s") != bl_["ideal_cycle_s"] or base.get("active_cavities") != bl_["active_cavities"]
        ):
            warnings.append(
                {
                    "field": "baseline",
                    "message": f"Норматив отличается от станка {mx}: {bl_['ideal_cycle_s']:g} с, {bl_['active_cavities']} гнезда.",
                }
            )
    return {"ok": not errors, "errors": errors, "warnings": warnings}


# ---------------------------------------------------------------- черновики


def _draft(db: Session, ctx: OrgContext, draft_id: str, own: bool = True) -> m.ScenarioDraft:
    d = db.get(m.ScenarioDraft, draft_id)
    if d is None or d.organization_id != ctx.org.id or (own and d.owner_id != ctx.user.id):
        raise _err(404, "not_found", "Черновик не найден.")
    return d


def draft_dict(db: Session, d: m.ScenarioDraft) -> dict:
    versions = db.scalars(
        select(m.ScenarioVersion).where(m.ScenarioVersion.draft_id == d.id).order_by(m.ScenarioVersion.version)
    ).all()
    return {
        "id": d.id,
        "description": d.description,
        "spec": d.spec,
        "validation": d.validation,
        "effects_origin": d.effects_origin,
        "ai_explanation": d.ai_explanation,
        "ai_error": d.ai_error,
        "ai_model": d.ai_model,
        "revision": d.revision,
        "versions": [{"id": v.id, "version": v.version, "created_at": v.created_at.isoformat()} for v in versions],
    }


def create_draft(
    db: Session, ctx: OrgContext, name: str, machine_id: str, duration_days: int, schedule_preset: str, description: str
) -> m.ScenarioDraft:
    if not ctx.can("scenarios.create", machine_id):
        raise _err(403, "forbidden", "Нет права создавать сценарии для этого станка.")
    base = machine_baseline(db, ctx, machine_id)
    if base["ideal_cycle_s"] is None:
        raise _err(422, "no_baseline", "У станка нет действующего норматива: сначала импортируйте его смены.")
    spec = {
        "name": name.strip() or "Новый сценарий",
        "machine_id": machine_id,
        "duration_days": int(duration_days),
        "timezone": "Asia/Almaty",
        "schedule": dict(SCHEDULE_PRESETS.get(schedule_preset, SCHEDULE_PRESETS["day"])),
        "baseline": {
            "ideal_cycle_s": base["ideal_cycle_s"],
            "active_cavities": base["active_cavities"],
            "target_good": base["target_good"],
        },
        "effects": dict(DEFAULT_EFFECTS),
    }
    d = m.ScenarioDraft(
        organization_id=ctx.org.id,
        owner_id=ctx.user.id,
        description=description.strip(),
        spec=spec,
        effects_origin="manual",
    )
    d.validation = validate(db, ctx, spec)
    db.add(d)
    db.commit()
    return d


def generate(db: Session, ctx: OrgContext, draft_id: str) -> m.ScenarioDraft:
    """ИИ переводит описание в эффекты. Ошибка модели сохраняется в черновике, условия не выдумываются."""
    d = _draft(db, ctx, draft_id)
    if not d.description.strip():
        raise _err(422, "required", "Опишите, что моделируем.")
    try:
        res = ai.generate_scenario_effects(d.description, d.spec)
    except ai.AssessmentError as e:
        d.ai_error = e.message
        d.updated_at = utcnow()
        db.commit()
        return d
    spec = dict(d.spec)
    spec["effects"] = res["effects"]
    d.spec = spec
    d.effects_origin = "ai"
    d.ai_explanation = res["explanation"]
    d.ai_model = res["model"]
    d.ai_error = None
    d.validation = validate(db, ctx, spec)
    d.revision += 1
    d.updated_at = utcnow()
    db.commit()
    return d


def patch(db: Session, ctx: OrgContext, draft_id: str, changes: dict, expected_revision: int) -> m.ScenarioDraft:
    d = _draft(db, ctx, draft_id)
    if d.revision != expected_revision:
        raise _err(409, "version_conflict", "Черновик изменился. Обновите данные.", {"current_revision": d.revision})
    spec = json.loads(json.dumps(d.spec))
    for key in ("name", "duration_days", "machine_id"):
        if key in changes:
            spec[key] = changes[key]
    for key in ("schedule", "baseline", "effects"):
        if key in changes and isinstance(changes[key], dict):
            spec[key] = {**spec[key], **changes[key]}
    if "effects" in changes and d.effects_origin == "ai":
        d.effects_origin = "manual"  # условия правил человек — подпись «составлено с ИИ» снимается
    if "description" in changes:
        d.description = str(changes["description"]).strip()
    d.spec = spec
    d.validation = validate(db, ctx, spec)  # черновик сохраняется даже с ошибками
    d.revision += 1
    d.updated_at = utcnow()
    db.commit()
    return d


def publish(db: Session, ctx: OrgContext, draft_id: str) -> m.ScenarioVersion:
    d = _draft(db, ctx, draft_id)
    v = validate(db, ctx, d.spec)
    d.validation = v
    if not v["ok"]:
        db.commit()
        raise _err(422, "scenario_invalid", "Запуск заблокирован: исправьте условия.", {"errors": v["errors"]})
    last = db.scalar(select(func.max(m.ScenarioVersion.version)).where(m.ScenarioVersion.draft_id == d.id)) or 0
    prev = db.scalar(
        select(m.ScenarioVersion).where(m.ScenarioVersion.draft_id == d.id, m.ScenarioVersion.version == last)
    )
    if prev is not None and prev.spec == d.spec:
        return prev  # те же условия — та же версия
    ver = m.ScenarioVersion(
        organization_id=ctx.org.id,
        draft_id=d.id,
        version=last + 1,
        spec=d.spec,
        description=d.description,
        effects_origin=d.effects_origin,
        created_by=ctx.user.id,
    )
    db.add(ver)
    db.commit()
    return ver


def start_run(
    db: Session, ctx: OrgContext, version_id: str, speed: float, seed: int | None, start_date: str | None
) -> m.SimulationRun:
    ver = db.get(m.ScenarioVersion, version_id)
    if ver is None or ver.organization_id != ctx.org.id or not ctx.can("scenarios.read", ver.spec["machine_id"]):
        raise _err(404, "not_found", "Сценарий не найден.")
    if not ctx.can("runs.control_own", ver.spec["machine_id"]):
        raise _err(403, "forbidden", "Нет права запускать прогоны для этого станка.")
    try:
        start = date.fromisoformat(start_date or "2026-11-01").isoformat()
    except ValueError:
        raise _err(422, "invalid_date", "Дата начала: ГГГГ-ММ-ДД.") from None
    seed = seed if seed is not None else random.SystemRandom().randint(1, 999_999)
    return emulator.create_scenario_run(db, ctx.org, ver, speed, seed, start, ctx.user.id)


def list_scenarios(db: Session, ctx: OrgContext) -> list[dict]:
    out = []
    for ver in db.scalars(
        select(m.ScenarioVersion)
        .where(m.ScenarioVersion.organization_id == ctx.org.id)
        .order_by(m.ScenarioVersion.created_at.desc())
    ):
        if not ctx.can("scenarios.read", ver.spec["machine_id"]):
            continue
        author = db.get(m.User, ver.created_by)
        runs = db.scalar(
            select(func.count()).select_from(m.SimulationRun).where(m.SimulationRun.scenario_version_id == ver.id)
        )
        out.append(
            {
                "id": ver.id,
                "draft_id": ver.draft_id,
                "version": ver.version,
                "name": ver.spec["name"],
                "machine_id": ver.spec["machine_id"],
                "duration_days": ver.spec["duration_days"],
                "effects": ver.spec["effects"],
                "effects_origin": ver.effects_origin,
                "author": author.display_name,
                "created_at": ver.created_at.isoformat(),
                "runs": runs,
                "own_draft": db.get(m.ScenarioDraft, ver.draft_id).owner_id == ctx.user.id,
            }
        )
    return out


# ---------------------------------------------------------------- «Что, если убрать замедления?» (экран 11)


def comparison(db: Session, ctx: OrgContext, shift: m.Shift, target_cycle_s: float | None) -> dict:
    """Детерминированный пересчёт: эпизоды замедления идут с заданным циклом, остановки и доля брака не меняются."""
    from .services import shift_input

    inp = shift_input(db, shift)
    c = metrics.compute(inp)
    if not c["complete"]:
        raise _err(422, "incomplete_shift", "Смена с неполными данными: расчёт «без замедлений» не выполняется.")
    eps = metrics.slowdown_episodes(inp)
    ideal, cav = shift.ideal_cycle_s, shift.active_cavities
    target = float(target_cycle_s) if target_cycle_s is not None else ideal
    if not eps:
        raise _err(422, "no_slowdown", "В смене нет эпизодов замедления.")
    slow_avg = sum(e["avg_duration_s"] * e["cycles"] for e in eps) / sum(e["cycles"] for e in eps)
    if not (ideal <= target <= slow_avg):
        raise _err(422, "invalid_condition", f"Целевой цикл должен быть от {ideal:g} до {slow_avg:g} с.")
    ep_cycles = {n for e in eps for n in range(e["first_cycle_no"], e["last_cycle_no"] + 1)}
    outside = sum(cy.produced for cy in inp.cycles if cy.cycle_no not in ep_cycles)
    ep_time = sum(cy.duration_s for cy in inp.cycles if cy.cycle_no in ep_cycles)
    produced_new = outside + ep_time / (target / cav)
    reject_rate = c["rejected"] / c["produced"]
    rejected_new = produced_new * reject_rate
    good_new = produced_new - rejected_new
    t = ideal / cav
    new = {
        "produced": produced_new,
        "rejected": rejected_new,
        "good": good_new,
        "fulfillment": good_new / shift.target_good if shift.target_good else None,
        "oee": good_new * t / c["planned_seconds"],
        "stop_seconds": c["stop_seconds"],
        "reject_rate": reject_rate,
    }
    old = {k: c[k] for k in ("produced", "rejected", "good", "fulfillment", "oee", "stop_seconds")} | {
        "reject_rate": reject_rate
    }
    return {
        "shift": {
            "id": shift.id,
            "external_id": shift.external_id,
            "machine": shift.machine.external_id,
            "product": shift.product,
            "source": db.get(m.DataSource, shift.source_id).slug,
            "target_good": shift.target_good,
        },
        "condition": {"slow_cycle_s": slow_avg, "target_cycle_s": target, "ideal_cycle_s": ideal, "episodes": len(eps)},
        "kept": {
            "planned_seconds": c["planned_seconds"],
            "run_seconds": c["run_seconds"],
            "ideal_cycle_s": ideal,
            "active_cavities": cav,
            "reject_rate": reject_rate,
        },
        "original": old,
        "scenario": new,
        "delta_good": good_new - c["good"],
        "note": "Расчёт при заданных условиях, а не прогноз и не проведённый эксперимент. Фактический результат может отличаться.",
    }
