"""Шаг стенда `seed scenario` (app/demo/scenario.py): пример сценария создаётся один раз, без ИИ, и запускается.

Своя организация, а не raduga-demo: новый прогон и источник sim-NNN изменили бы ожидания соседних тестов сценариев.
"""

from sqlalchemy import func, select

from app.accounts.auth import hash_password
from app.core.config import PARTICIPANT_DIR
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.equipment import Area, Machine
from app.db.models.simulation import ScenarioDraft, ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.demo import scenario
from app.simulation import ai
from app.sources import ingestion

ORG = "scenario-seed-test"
EMPTY_ORG = "scenario-seed-empty"


def _org(slug: str, *, with_master: bool) -> None:
    """Организация с TPA-01 и учебной S01 (норматив станка); мастер на участке — по флагу."""
    with session_factory()() as db:
        if db.scalar(select(Organization).where(Organization.slug == slug)):
            return
        org = Organization(slug=slug, title="Проверка примера сценария")
        db.add(org)
        db.flush()
        area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
        db.add(area)
        db.flush()
        db.add(Machine(organization_id=org.id, area_id=area.id, external_id="TPA-01", title="TPA-01"))
        src = DataSource(organization_id=org.id, slug="training-01", title="Учебный набор", kind="import")
        db.add(src)
        if with_master:
            user = User(
                username=f"{slug}-master",
                display_name="Мастер",
                email=None,
                password_hash=hash_password("unused-password-1"),
            )
            db.add(user)
            db.flush()
            ms = Membership(user_id=user.id, organization_id=org.id, status="active")
            db.add(ms)
            db.flush()
            db.add(RoleAssignment(membership_id=ms.id, role="master", scope_type="area", scope_ids=["plastics"]))
        db.flush()
        files = [(p.name, p.read_bytes()) for p in sorted((PARTICIPANT_DIR / "basic" / "S01").glob("*.csv"))]
        batch = ingestion.create_preview(db, org, src, files, None)
        assert batch.report["can_commit"]
        ingestion.commit_batch(db, org, src, batch)


def _count(db, model, org_id):
    return db.scalar(select(func.count()).select_from(model).where(model.organization_id == org_id))


def test_seed_creates_running_scenario_once_without_model(monkeypatch):
    def no_model(*_args, **_kwargs):
        raise AssertionError("пример сценария не должен вызывать модель")

    monkeypatch.setattr(ai, "generate_scenario_effects", no_model)
    _org(ORG, with_master=True)

    with session_factory()() as db:
        first = scenario.seed_scenario(db, ORG)
    assert first["created"] is True and first["run_id"]

    with session_factory()() as db:
        again = scenario.seed_scenario(db, ORG)
    # повтор находит ту же версию и тот же прогон, ничего нового не заводит
    assert again == {"org": ORG, "created": False, "run_id": first["run_id"]}

    with session_factory()() as db:
        org = db.scalar(select(Organization).where(Organization.slug == ORG))
        assert _count(db, ScenarioDraft, org.id) == 1
        assert _count(db, ScenarioVersion, org.id) == 1
        assert _count(db, SimulationRun, org.id) == 1
        run = db.get(SimulationRun, first["run_id"])
        version = db.get(ScenarioVersion, run.scenario_version_id)
        draft = db.get(ScenarioDraft, version.draft_id)
    assert run.kind == "scenario" and run.status == "running"
    assert run.speed == scenario.SPEED and run.seed == scenario.SEED
    assert version.spec["name"] == scenario.NAME and version.spec["duration_days"] == 21
    assert version.spec["effects"] == scenario.EFFECTS
    # условия ручные — не выдаются за ответ ИИ
    assert version.effects_origin == "manual" and draft.ai_model is None

    # прогон упал (например, стенд остановили посреди старта) — повтор запускает новый на той же версии
    with session_factory()() as db:
        db.get(SimulationRun, first["run_id"]).status = "failed"
        db.commit()
    with session_factory()() as db:
        retry = scenario.seed_scenario(db, ORG)
    assert retry["created"] is True and retry["run_id"] != first["run_id"]
    with session_factory()() as db:
        org = db.scalar(select(Organization).where(Organization.slug == ORG))
        assert _count(db, ScenarioVersion, org.id) == 1
        assert db.get(SimulationRun, retry["run_id"]).scenario_version_id == version.id


def test_seed_skips_without_member_who_may_run():
    _org(EMPTY_ORG, with_master=False)
    with session_factory()() as db:
        r = scenario.seed_scenario(db, EMPTY_ORG)
    assert r["org"] == EMPTY_ORG and "skipped" in r
