"""Демо-участок (app/demo/floor.py): детерминированные CSV, обычный импорт и задуманные исходы дня.

Засевается в отдельную организацию: в общей raduga-demo новые станки изменили бы ожидания соседних тестов.
"""

from sqlalchemy import select

from app.db.models.accounts import Organization
from app.db.models.equipment import Area
from app.db.models.shifts import Shift
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.demo import floor
from app.demo.seed import seed_floor
from app.shifts import metrics
from app.shifts.queries import shift_input

ORG = "floor-test"


def _csv_rows(name: str) -> list[list[str]]:
    text = dict(floor.floor_files())[name].decode("utf-8")
    return [line.split(",") for line in text.strip().splitlines()[1:]]


def test_files_are_deterministic_and_states_cover_each_shift():
    assert floor.floor_files() == floor.floor_files()
    states = _csv_rows("states.csv")
    for machine in floor.MACHINES:
        own = [r for r in states if r[0] == machine]
        # лента без разрывов: каждое состояние начинается там, где кончилось предыдущее
        assert own[0][3] == floor.SHIFT_START.isoformat() and own[-1][4] == floor.SHIFT_END.isoformat()
        assert all(a[4] == b[3] for a, b in zip(own, own[1:], strict=False))
    # у каждой остановки есть сообщение станка и запись мастера — свидетельства для разбора
    assert len(_csv_rows("messages.csv")) == len(_csv_rows("notes.csv")) == sum(len(d.stops) for d in floor.PLAN)


def _org_with_plastics_area() -> None:
    with session_factory()() as db:
        if db.scalar(select(Organization).where(Organization.slug == ORG)):
            return
        org = Organization(slug=ORG, title="Проверка демо-участка")
        db.add(org)
        db.flush()
        db.add(Area(organization_id=org.id, slug="plastics", title="Пластмассы"))
        db.commit()


def test_seed_imports_once_and_day_has_every_outcome():
    _org_with_plastics_area()
    first = seed_floor(ORG)
    assert first["new_records"] > 0
    # повторный запуск: те же строки — дубликаты, ничего не добавлено
    assert seed_floor(ORG)["new_records"] == 0

    with session_factory()() as db:
        org = db.scalar(select(Organization).where(Organization.slug == ORG))
        src = db.scalar(
            select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == floor.SOURCE_SLUG)
        )
        assert src.kind == floor.SOURCE_KIND
        outcome = {}
        for shift in db.scalars(select(Shift).where(Shift.source_id == src.id)):
            calc = metrics.compute(shift_input(db, shift))
            outcome[shift.machine.external_id] = (
                "none" if not calc["complete"] else "below" if calc["shortfall"] > 0 else "ok"
            )
    assert outcome == {"TPA-01": "below", "TPA-02": "ok", "TPA-03": "ok", "TPA-04": "below", "TPA-05": "none"}


def test_case_source_is_first_in_both_selectors(as_user):
    """Даже более ранний по алфавиту импорт оставляет данные кейса первым выбором."""
    with session_factory()() as db:
        org = db.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        src = DataSource(organization_id=org.id, slug="aaa-showcase", title="Витрина", kind=floor.SOURCE_KIND)
        extra = DataSource(organization_id=org.id, slug="aaa-import", title="Архив", kind="import")
        db.add_all([src, extra])
        db.commit()
        src_id, extra_id = src.id, extra.id
    try:
        client = as_user("anna")
        for route, field in [("capabilities", "sources"), ("sources", "data")]:
            sources = client.get(f"/api/v1/organizations/raduga-demo/{route}").json()[field]
            assert sources[0]["slug"] == "training-01"
            assert sources[0]["title"] == "Данные кейса · S01–S10"
            assert sources[-1]["slug"] == "aaa-showcase"
    finally:
        with session_factory()() as db:
            db.delete(db.get(DataSource, src_id))
            db.delete(db.get(DataSource, extra_id))
            db.commit()
