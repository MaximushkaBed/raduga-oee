"""Сценарии: черновик → (ИИ) условия → проверка → неизменяемая версия → прогон; расчёт «без замедлений».

Поток работы (экраны 05, 06, 11):
- черновик создаётся с действующим нормативом станка и условиями по умолчанию;
- ИИ по описанию словами предлагает параметры эффектов ScenarioSpecV1 (рост цикла,
  доля брака, режим остановок, задержки сырья, пропуски связи) — ни циклов, ни арифметических ограничений он не создаёт;
- validate проверяет значения и связи: график, норматив станка, физическую ёмкость смены, права.
  Неверные условия блокируют публикацию и запуск, но черновик сохраняется вместе с ошибками;
- опубликованная версия неизменяема; прогон по ней детерминирован по seed (generator.py, emulator.py).
Без подключённой модели условия задаются вручную — это не выдаётся за ответ ИИ (effects_origin = manual).
См. specs/backend/modules/experiments.md и 0005-llm-as-advisor-with-validated-output.md.

Что модуль намеренно НЕ делает: не генерирует события и не двигает часы прогона (generator.py,
emulator.py), не вызывает модель напрямую (ai.generate_scenario_effects).

"""

from __future__ import annotations

import json
import logging
import math
import random
from collections.abc import Callable
from datetime import UTC, date

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.config import CONTRACTS_DIR
from app.db.crud import accounts as accounts_crud
from app.db.crud import equipment as equipment_crud
from app.db.crud import shifts as shifts_crud
from app.db.crud import simulation as simulation_crud
from app.db.crud import sources as sources_crud
from app.db.models.shifts import Shift
from app.db.models.simulation import ScenarioDraft, ScenarioVersion, SimulationRun
from app.db.types import utcnow
from app.llm.port import ModelError
from app.observability import log_event
from app.shifts.comparison import ComparisonUnavailable, without_slowdowns
from app.shifts.queries import shift_input
from app.simulation import ai, emulator, generator

DEFAULT_EFFECTS = {
    "stop_profile": "mixed",
    "cycle_multiplier_end": 1.0,
    "reject_rate": 0.05,
    "raw_material_delays": False,
    "signal_gaps": False,
}
SCHEDULE_PRESETS = {
    "day": {
        "shifts_per_day": 1,
        "start_local": "08:00",
        "duration_minutes": 480,
        "break_offset_minutes": 230,
        "break_minutes": 30,
    },
}
# Генератор поддерживает один часовой пояс данных (UTC+05:00), см. review.md, «Компромиссы».
SCENARIO_TIMEZONE = "Asia/Almaty"
SPEC_FIELDS = ("name", "machine_id", "duration_days", "timezone", "schedule", "baseline", "effects")
MINUTES_PER_DAY = 1440
SECONDS_PER_MINUTE = 60
# Доля брака выше этой — допустимое, но подозрительное значение: предупреждение, а не ошибка.
REJECT_RATE_WARNING = 0.5
DEFAULT_START_DATE = "2026-11-01"
MAX_RANDOM_SEED = 999_999


def _err(status: int, code: str, message: str, details: dict | None = None):
    """HTTPException в общем формате ошибки API."""
    return HTTPException(status, {"code": code, "message": message, "details": details or {}})


def schema() -> dict:
    """JSON Schema условий сценария (spec/contracts/scenario.schema.json)."""
    return json.loads((CONTRACTS_DIR / "scenario.schema.json").read_text(encoding="utf-8"))


def machine_baseline(db: Session, ctx: OrgContext, machine_ext: str) -> dict:
    """Действующий норматив станка — из его последней импортированной смены (снимок, не правка истории).

    Возвращает идеальный цикл (секунды), число гнёзд, задание (шт) и изделие; если смен нет — значения None.
    Станок чужой или вне области scenarios.read — 404.
    """
    machine = equipment_crud.machine_by_external_id(db, ctx.org.id, machine_ext)
    if machine is None or not ctx.can("scenarios.read", machine_ext):
        raise _err(404, "not_found", "Станок не найден.")
    # Норматив берётся только из реальных (импортированных) смен, не из прогонов эмулятора.
    shift = shifts_crud.latest_imported_for_machine(db, machine.id)
    if shift is None:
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
        "ideal_cycle_s": shift.ideal_cycle_s,
        "active_cavities": shift.active_cavities,
        "target_good": shift.target_good,
        "product": shift.product,
        "from_shift": shift.external_id,
        "from_date": shift.start.date().isoformat(),
    }


# =====================================================================================================
# Проверка условий
# =====================================================================================================


def validate(db: Session, ctx: OrgContext, spec: dict, *, for_publication: bool = True) -> dict:
    """Проверяет условия сценария целиком и возвращает {"ok", "errors", "warnings"}.

    Не бросает исключений: ошибки собираются списком с указанием поля, чтобы черновик сохранился и
    интерфейс подсветил все проблемы сразу. ok=False блокирует публикацию. Проверяются набор полей,
    диапазоны значений, график (одна смена в день, перерыв внутри смены, конец до полуночи), норматив,
    физическая ёмкость смены (задание не больше теоретического максимума, шт) и права на станок.
    Расхождение с нормативом станка — предупреждение, а не ошибка: сценарий «что, если» вправе его менять.
    """
    errors: list[dict] = []
    warnings: list[dict] = []

    def err(field, message):
        errors.append({"field": field, "message": message})

    extra = set(spec) - set(SPEC_FIELDS)
    if extra:
        err(",".join(sorted(extra)), "Лишние поля условий.")
    for k in SPEC_FIELDS:
        if k not in spec:
            err(k, "Поле обязательно.")
    if errors:
        return {"ok": False, "errors": errors, "warnings": warnings}

    name = spec["name"]
    if not isinstance(name, str) or not (1 <= len(name.strip()) <= 120):
        err("name", "Название: от 1 до 120 символов.")
    if spec["timezone"] != SCENARIO_TIMEZONE:
        err("timezone", "Часовой пояс данных — Asia/Almaty.")
    days = spec["duration_days"]
    # bool — подкласс int в Python: True не должен сойти за «1 день»
    if not isinstance(days, int) or isinstance(days, bool) or not (1 <= days <= 90):
        err("duration_days", "Длительность: от 1 до 90 дней.")

    schedule = spec["schedule"] if isinstance(spec["schedule"], dict) else {}
    try:
        if type(schedule.get("shifts_per_day")) is not int or schedule["shifts_per_day"] != 1:
            err("schedule.shifts_per_day", "Поддерживается одна смена в день.")
        start_local = schedule["start_local"]
        if not isinstance(start_local, str) or len(start_local) != 5 or start_local[2] != ":":
            raise ValueError
        hh, mm = map(int, start_local.split(":"))
        if not (0 <= hh < 24 and 0 <= mm < 60):
            raise ValueError
        duration_min = schedule["duration_minutes"]
        break_offset_min = schedule["break_offset_minutes"]
        break_min = schedule["break_minutes"]
        if any(type(value) is not int for value in (duration_min, break_offset_min, break_min)):
            raise ValueError
        if not (60 <= duration_min <= MINUTES_PER_DAY):
            err("schedule.duration_minutes", "Длительность смены: от 60 до 1440 минут.")
        if hh * 60 + mm + duration_min > MINUTES_PER_DAY:
            err("schedule.duration_minutes", "Смена должна закончиться до полуночи того же дня.")
        if break_offset_min < 0 or break_min < 0 or break_offset_min + break_min > duration_min:
            err("schedule.break_offset_minutes", "Перерыв должен лежать внутри смены.")
        if duration_min - break_min <= 0:
            err("schedule.break_minutes", "После перерыва не остаётся планового времени.")
    except (KeyError, ValueError, TypeError):
        err("schedule", "График задан неверно: начало ЧЧ:ММ, длительность и перерыв — целые минуты.")
        duration_min = break_min = 0  # ёмкость смены ниже не проверяется — графика нет

    base = spec["baseline"] if isinstance(spec["baseline"], dict) else {}
    try:
        ideal_cycle_s = base["ideal_cycle_s"]
        cavities = base["active_cavities"]
        target_good = base["target_good"]
        if (
            type(ideal_cycle_s) not in (int, float)
            or not math.isfinite(ideal_cycle_s)
            or type(cavities) is not int
            or type(target_good) is not int
        ):
            raise ValueError
        if ideal_cycle_s <= 0:
            err("baseline.ideal_cycle_s", "Идеальный цикл должен быть больше нуля.")
        if not (1 <= cavities <= 2**31 - 1):
            err("baseline.active_cavities", "Число гнёзд вне диапазона производственного факта.")
        if not (0 <= target_good <= 2**31 - 1):
            err("baseline.target_good", "Задание вне диапазона производственного факта.")
        if ideal_cycle_s > 0 and cavities >= 1 and duration_min:
            # теоретический максимум, шт = плановое время смены, с / идеальное время на штуку, с
            planned_s = (duration_min - break_min) * SECONDS_PER_MINUTE
            try:
                generator.check_cycle_budget(days, planned_s, ideal_cycle_s)
            except ValueError as exc:
                err("baseline.ideal_cycle_s", str(exc))
            else:
                # Незавершённый цикл не даёт изделий ни в одном гнезде.
                capacity = int(planned_s / ideal_cycle_s) * cavities
                if target_good > capacity:
                    err(
                        "baseline.target_good",
                        f"Задание {target_good} шт больше теоретического максимума смены {capacity} шт.",
                    )
                shortest = round(ideal_cycle_s * generator.MIN_CYCLE_SHARE, 1)
                if int(planned_s / shortest) * cavities >= 2**31:
                    err("baseline.active_cavities", "Выпуск смены может превысить диапазон счётчика продукции.")
    except (KeyError, ValueError, TypeError, OverflowError, ZeroDivisionError):
        err("baseline", "Норматив задан неверно.")

    effects = spec["effects"] if isinstance(spec["effects"], dict) else {}
    try:
        if effects.get("stop_profile", "mixed") not in generator.STOP_PROFILES:
            err("effects.stop_profile", "Выберите режим фоновых остановок из списка.")
        cycle_multiplier_end = effects["cycle_multiplier_end"]
        reject_rate = effects["reject_rate"]
        if any(type(value) not in (int, float) for value in (cycle_multiplier_end, reject_rate)):
            raise ValueError
        if not (1 <= cycle_multiplier_end <= 4):
            err("effects.cycle_multiplier_end", "Рост цикла к концу сценария: от ×1 до ×4.")
        if not (0 <= reject_rate <= 1):
            err("effects.reject_rate", "Доля брака: от 0 до 1.")
        elif reject_rate > REJECT_RATE_WARNING:
            warnings.append(
                {"field": "effects.reject_rate", "message": "Брак больше 50% — проверьте, это ли имелось в виду."}
            )
        if not isinstance(effects["raw_material_delays"], bool) or not isinstance(effects["signal_gaps"], bool):
            err("effects", "Задержки сырья и пропуски связи — да/нет.")
    except (KeyError, ValueError, TypeError):
        err("effects", "Условия эффектов заданы неверно.")

    machine_ext = spec["machine_id"]
    machine = equipment_crud.machine_by_external_id(db, ctx.org.id, machine_ext)
    # станок вне области чтения описывается так же, как несуществующий (ADR-0007)
    if machine is None or not ctx.can("scenarios.read", machine_ext):
        err("machine_id", "Станок не найден.")
    elif for_publication and not ctx.can("scenarios.create", machine_ext):
        err("machine_id", "Нет права создавать сценарии для этого станка.")
    else:
        machine_norm = machine_baseline(db, ctx, machine_ext)
        differs = (
            base.get("ideal_cycle_s") != machine_norm["ideal_cycle_s"]
            or base.get("active_cavities") != machine_norm["active_cavities"]
        )
        if machine_norm["ideal_cycle_s"] is not None and differs:
            warnings.append(
                {
                    "field": "baseline",
                    "message": f"Норматив отличается от станка {machine_ext}: {machine_norm['ideal_cycle_s']:g} с, {machine_norm['active_cavities']} гнезда.",
                }
            )
    return {"ok": not errors, "errors": errors, "warnings": warnings}


# =====================================================================================================
# Черновики и версии
# =====================================================================================================


def get_draft(db: Session, ctx: OrgContext, draft_id: str, *, for_update: bool = False) -> ScenarioDraft:
    """Прочитать свой черновик. Команды записи блокируют его до завершения транзакции."""
    draft = simulation_crud.owned_draft(db, draft_id, ctx.org.id, ctx.user.id, for_update=for_update)
    if draft is None or not ctx.can("scenarios.read", draft.spec["machine_id"]):
        raise _err(404, "not_found", "Черновик не найден.")
    if for_update:
        ctx.require("scenarios.create", draft.spec["machine_id"])
    return draft


def _check_revision(draft: ScenarioDraft, expected: int) -> None:
    """Вернуть клиенту текущую ревизию, если черновик уже изменился."""
    if draft.revision != expected:
        raise _err(
            409, "version_conflict", "Черновик изменился. Обновите данные.", {"current_revision": draft.revision}
        )


def draft_dict(db: Session, d: ScenarioDraft) -> dict:
    """Черновик для ответа API: условия, результат проверки, происхождение эффектов, ошибка ИИ, версии."""
    versions = simulation_crud.versions_for_draft(db, d.id)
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
) -> ScenarioDraft:
    """Создаёт черновик с нормативом станка, пресетом графика и эффектами по умолчанию.

    Требует scenarios.create на станок (403). Станок без импортированных смен — 422 no_baseline:
    без норматива сценарий не с чем сравнивать. Неизвестный пресет графика заменяется дневным.
    """
    if not ctx.can("scenarios.create", machine_id):
        raise _err(403, "forbidden", "Нет права создавать сценарии для этого станка.")
    base = machine_baseline(db, ctx, machine_id)
    if base["ideal_cycle_s"] is None:
        raise _err(422, "no_baseline", "У станка нет действующего норматива: сначала импортируйте его смены.")
    spec = {
        "name": name.strip() or "Новый сценарий",
        "machine_id": machine_id,
        "duration_days": int(duration_days),
        "timezone": SCENARIO_TIMEZONE,
        "schedule": dict(SCHEDULE_PRESETS.get(schedule_preset, SCHEDULE_PRESETS["day"])),
        "baseline": {
            "ideal_cycle_s": base["ideal_cycle_s"],
            "active_cavities": base["active_cavities"],
            "target_good": base["target_good"],
        },
        "effects": dict(DEFAULT_EFFECTS),
    }
    validation = validate(db, ctx, spec)
    draft = simulation_crud.create_scenario_draft(
        db,
        organization_id=ctx.org.id,
        owner_id=ctx.user.id,
        description=description.strip(),
        spec=spec,
        effects_origin="manual",
        validation=validation,
    )
    db.commit()
    return draft


def generate(
    db: Session,
    ctx: OrgContext,
    draft_id: str,
    refresh_context: Callable[[], OrgContext],
    intent: ai.GenerationIntent = "interpret",
) -> ScenarioDraft:
    """Предлагает эффекты по описанию владельца и заново проверяет условия черновика.

    После вызова модели проверяем текущую сессию, право на станок и ревизию черновика.
    При конфликте возвращаем 409. Ошибку провайдера сохраняем без изменения условий.
    """
    draft = get_draft(db, ctx, draft_id)
    ctx.require("scenarios.create", draft.spec["machine_id"])
    description, spec, revision = draft.description, draft.spec, draft.revision
    if not description.strip():
        raise _err(422, "required", "Опишите, что моделируем.")
    db.close()  # Пока модель отвечает, мастер может править черновик, а соединение свободно.

    error_message = None
    error_code = None
    try:
        result = ai.generate_scenario_effects(description, spec, intent)
    except ModelError as exc:
        result = None
        error_message = exc.message
        error_code = exc.code
        outcome = "unchanged" if error_code == "no_alternative" else "provider_error"

    draft = get_draft(db, ctx, draft_id, for_update=True)
    active = refresh_context()
    active.require("scenarios.create", draft.spec["machine_id"])
    _check_revision(draft, revision)
    if result is not None:
        draft.spec = {**draft.spec, "effects": result["effects"]}
        draft.effects_origin = "ai"
        draft.ai_explanation = result["explanation"]
        draft.ai_model = result["model"]
        draft.validation = validate(db, active, draft.spec)
        outcome = "accepted" if draft.validation["ok"] else "invalid_conditions"
    draft.ai_error = error_message
    draft.revision += 1
    draft.updated_at = utcnow()
    db.commit()
    log_event(
        logging.getLogger(__name__),
        logging.WARNING if error_code else logging.INFO,
        "simulation.conditions_generated",
        draft_id=draft.id,
        revision=draft.revision,
        intent=intent,
        outcome=outcome,
        error_code=error_code,
    )
    return draft


def patch(db: Session, ctx: OrgContext, draft_id: str, changes: dict, expected_revision: int) -> ScenarioDraft:
    """Частично меняет черновик и заново проверяет условия.

    Только для владельца; устаревшая expected_revision — 409 version_conflict. Вложенные schedule,
    baseline и effects сливаются с текущими значениями поле за полем. Черновик сохраняется даже
    с ошибками проверки — их видно в validation.
    """
    draft = get_draft(db, ctx, draft_id, for_update=True)
    _check_revision(draft, expected_revision)
    spec = json.loads(json.dumps(draft.spec))  # глубокая копия: изменение не должно задеть загруженный объект
    for key in ("name", "duration_days", "machine_id"):
        if key in changes:
            spec[key] = changes[key]
    for key in ("schedule", "baseline", "effects"):
        if key in changes and isinstance(changes[key], dict):
            spec[key] = {**spec[key], **changes[key]}
    if "effects" in changes and draft.effects_origin == "ai":
        draft.effects_origin = "manual"  # условия правил человек — подпись «составлено с ИИ» снимается
    if "description" in changes:
        draft.description = str(changes["description"]).strip()
    draft.spec = spec
    draft.validation = validate(db, ctx, spec)  # черновик сохраняется даже с ошибками
    draft.revision += 1
    draft.updated_at = utcnow()
    db.commit()
    return draft


def publish(db: Session, ctx: OrgContext, draft_id: str) -> ScenarioVersion:
    """Публикует неизменяемую версию условий черновика.

    Условия проверяются заново на момент публикации (права и норматив могли измениться); ошибки —
    422 scenario_invalid, запуск заблокирован. Повторная публикация тех же условий возвращает
    прежнюю версию, а не плодит одинаковые.
    """
    draft = get_draft(db, ctx, draft_id, for_update=True)
    validation = validate(db, ctx, draft.spec)
    draft.validation = validation
    if not validation["ok"]:
        db.commit()  # сохраняем свежий результат проверки, чтобы интерфейс показал ошибки
        raise _err(422, "scenario_invalid", "Запуск заблокирован: исправьте условия.", {"errors": validation["errors"]})
    last = simulation_crud.last_version_number(db, draft.id) or 0
    prev = simulation_crud.draft_version(db, draft.id, last)
    if prev is not None and prev.spec == draft.spec:
        return prev  # те же условия — та же версия
    ver = simulation_crud.create_scenario_version(
        db,
        organization_id=ctx.org.id,
        draft_id=draft.id,
        version=last + 1,
        spec=draft.spec,
        description=draft.description,
        effects_origin=draft.effects_origin,
        created_by=ctx.user.id,
    )
    db.commit()
    return ver


def start_run(
    db: Session, ctx: OrgContext, version_id: str, speed: float, seed: int | None, start_date: str | None
) -> SimulationRun:
    """Запускает прогон по версии сценария.

    Версия вне области scenarios.read — 404; нет runs.control_own — 403; неверная дата — 422.
    seed не задан — выбирается случайно и сохраняется в прогоне: прогон можно воспроизвести (ADR-0010).
    """
    ver = simulation_crud.get_scenario_version(db, version_id)
    if ver is None or ver.organization_id != ctx.org.id or not ctx.can("scenarios.read", ver.spec["machine_id"]):
        raise _err(404, "not_found", "Сценарий не найден.")
    if not ctx.can("runs.control_own", ver.spec["machine_id"]):
        raise _err(403, "forbidden", "Нет права запускать прогоны для этого станка.")
    # Ранее опубликованная версия могла пройти прежние, более мягкие проверки.
    validation = validate(db, ctx, ver.spec, for_publication=False)
    if not validation["ok"]:
        raise _err(422, "scenario_invalid", "Условия версии не поддерживаются.", {"errors": validation["errors"]})
    try:
        start = date.fromisoformat(start_date or DEFAULT_START_DATE).isoformat()
        plans = generator.schedule(ver.spec, start)
        # Перевод первой даты в UTC и конец последней смены должны помещаться в datetime.
        plans[0].start.astimezone(UTC)
    except (ValueError, OverflowError):
        raise _err(422, "invalid_date", "Дата начала: ГГГГ-ММ-ДД.") from None
    seed = seed if seed is not None else random.SystemRandom().randint(1, MAX_RANDOM_SEED)
    return emulator.create_scenario_run(db, ctx.org, ver, speed, seed, start, ctx.user.id)


def list_scenarios(db: Session, ctx: OrgContext) -> list[dict]:
    """Опубликованные версии сценариев по станкам из области scenarios.read, новые сверху, с числом прогонов."""
    out = []
    for ver in simulation_crud.versions_for_org(db, ctx.org.id):
        if not ctx.can("scenarios.read", ver.spec["machine_id"]):
            continue
        author = accounts_crud.get_user(db, ver.created_by)
        runs = simulation_crud.count_for_version(db, ver.id)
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
                "own_draft": simulation_crud.get_scenario_draft(db, ver.draft_id).owner_id == ctx.user.id,
            }
        )
    return out


# =====================================================================================================
# «Что, если убрать замедления?» (экран 11)
# =====================================================================================================


def comparison(db: Session, shift: Shift, target_cycle_s: float | None) -> dict:
    """Дополняет расчёт по наблюдениям смены сведениями о станке и источнике для экрана сценариев."""
    try:
        result = without_slowdowns(shift_input(db, shift), target_cycle_s)
    except ComparisonUnavailable as exc:
        raise _err(422, exc.code, str(exc)) from exc
    return {
        "shift": {
            "id": shift.id,
            "external_id": shift.external_id,
            "machine": shift.machine.external_id,
            "product": shift.product,
            "source": sources_crud.get_data_source(db, shift.source_id).slug,
            "target_good": shift.target_good,
        },
        **result,
        "note": "Расчёт при заданных условиях, а не прогноз и не проведённый эксперимент. Фактический результат может отличаться.",
    }
