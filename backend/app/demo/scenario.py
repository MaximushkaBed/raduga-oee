"""Пример сценария для стенда: чтобы вкладка «Прогноз» не была пустой при первом показе.

Прогнозы выпускаются только внутри прогона сценария после трёх полных смен (ADR-0011,
app/forecasts/forecasting.py). Учебный набор и демо-участок сценариев не содержат, поэтому без этого
шага жюри видело бы пустой экран прогноза. Здесь сценарий проходит обычный путь мастера —
create_draft → patch → publish → start_run — с теми же проверками прав и условий, что и в API.

Условия задаются вручную и помечены как ручные (effects_origin = manual): модель не вызывается,
поэтому шаг работает и без ключа ИИ. seed фиксирован — показ воспроизводим. Скорость ×5000:
смена проходит примерно за 6 с, первые прогнозы появляются примерно через минуту после старта стенда,
а сам прогон двигают виртуальные часы (app.simulation.runner), а не этот шаг.
"""

from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.accounts.auth import Grant, OrgContext
from app.db.crud import accounts as accounts_crud
from app.db.crud import equipment as equipment_crud
from app.db.crud import simulation as simulation_crud
from app.simulation import scenarios

NAME = "Пример: постепенное замедление и задержки сырья"
DESCRIPTION = (
    "Пример для стенда: за три недели цикл постепенно растёт на треть, сырьё иногда приходит с задержкой. "
    "Условия заданы вручную, без ИИ."
)
MACHINE = "TPA-01"
DURATION_DAYS = 21
EFFECTS = {
    "stop_profile": "mixed",
    "cycle_multiplier_end": 1.35,
    "reject_rate": 0.04,
    "raw_material_delays": True,
    "signal_gaps": False,
}
SPEED = 5000.0
SEED = 1101


def _author_context(db: Session, org_id: str) -> OrgContext | None:
    """Контекст участника, который вправе создать и запустить сценарий на станке; мастер — в первую очередь.

    Сценарий заводится от имени реального участника, а не в обход прав: черновик будет его «своим»,
    а прогон — его прогоном, как если бы он нажал «Запустить» сам.
    """
    org = accounts_crud.get_organization(db, org_id)
    areas = {a.id: a.slug for a in equipment_crud.areas_for_org(db, org_id)}
    machine_area = {mc.external_id: areas[mc.area_id] for mc in equipment_crud.machines_for_org(db, org_id)}
    candidates = []
    for ms in accounts_crud.active_org_memberships(db, org_id):
        user = accounts_crud.get_user(db, ms.user_id)
        if user is None or not user.is_active:
            continue
        grants = [Grant(a.role, a.scope_type, list(a.scope_ids or [])) for a in ms.assignments]
        ctx = OrgContext(user=user, org=org, grants=grants, machine_area=machine_area)
        if ctx.can("scenarios.create", MACHINE) and ctx.can("runs.control_own", MACHINE):
            candidates.append(ctx)
    # мастер — тот, кто по ТЗ запускает сценарии; среди равных порядок по логину, чтобы выбор был устойчивым
    candidates.sort(key=lambda c: ("master" not in c.roles, c.user.username))
    return candidates[0] if candidates else None


def seed_scenario(db: Session, org_slug: str) -> dict:
    """Создаёт и запускает пример сценария в организации; повторный запуск ничего не дублирует.

    Возвращает {"org", "created", "run_id"} либо {"org", "skipped": причина}, если сценарий
    создать нельзя (нет станка, норматива или участника с правом запуска) — стенд при этом не падает.
    Признак повтора — опубликованная версия с тем же названием и живой прогон (не failed). Если версия
    есть, а прогона нет или он упал (например, стенд остановили посреди старта), прогон запускается заново:
    иначе «Прогноз» остался бы пустым навсегда, хотя повторный запуск стенда «ничего не сделал».
    """
    org = accounts_crud.org_by_slug(db, org_slug)
    if org is None:
        raise SystemExit(f"Организации {org_slug} нет: сначала выполните python -m app.demo.seed demo.")
    existing = next((v for v in simulation_crud.versions_for_org(db, org.id) if v.spec.get("name") == NAME), None)
    if existing is not None:
        run = next(
            (
                r
                for r in simulation_crud.scenario_runs_for_org(db, org.id)
                if r.scenario_version_id == existing.id and r.status != "failed"
            ),
            None,
        )
        if run is not None:
            return {"org": org.slug, "created": False, "run_id": run.id}

    ctx = _author_context(db, org.id)
    if ctx is None:
        return {"org": org.slug, "skipped": f"нет участника с правом запускать сценарии на {MACHINE}"}
    try:
        if existing is not None:
            run = scenarios.start_run(db, ctx, existing.id, SPEED, SEED, None)
            return {"org": org.slug, "created": True, "run_id": run.id}
        draft = scenarios.create_draft(db, ctx, NAME, MACHINE, DURATION_DAYS, "day", DESCRIPTION)
        draft = scenarios.patch(db, ctx, draft.id, {"effects": EFFECTS}, draft.revision)
        version = scenarios.publish(db, ctx, draft.id)
        run = scenarios.start_run(db, ctx, version.id, SPEED, SEED, None)
    except HTTPException as exc:
        # например, 422 no_baseline: у станка ещё нет импортированных смен — сид сначала нужен demo --import-fixtures
        db.rollback()
        return {"org": org.slug, "skipped": exc.detail.get("message", str(exc.detail))}
    return {"org": org.slug, "created": True, "run_id": run.id}
