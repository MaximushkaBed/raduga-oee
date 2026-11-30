"""Прогоны и версии сценариев в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Collection, Sequence
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db.models.equipment import Machine
from app.db.models.shifts import Shift
from app.db.models.simulation import ScenarioDraft, ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource


def scenario_runs_for_org(db: Session, org_id: str) -> Sequence[SimulationRun]:
    """Сценарные прогоны организации, новые сверху."""
    return db.scalars(
        select(SimulationRun)
        .where(SimulationRun.organization_id == org_id, SimulationRun.kind == "scenario")
        .order_by(SimulationRun.created_at.desc())
    ).all()


def get_simulation_run(db: Session, identifier: str) -> SimulationRun | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(SimulationRun, identifier)


def previous_product(db: Session, version_id: str, source_id: str) -> str | None:
    """Восстанавливает изделие по ранее созданным сменам версии сценария."""
    return db.scalar(
        select(Shift.product)
        .join(SimulationRun, SimulationRun.source_id == Shift.source_id)
        .where(SimulationRun.scenario_version_id == version_id)
        .order_by((Shift.source_id == source_id).desc(), SimulationRun.created_at, Shift.start, Shift.id)
        .limit(1)
    )


def imported_product(db: Session, org_id: str, machine_ext: str) -> str | None:
    """Ищет последнее импортированное изделие этого станка в организации."""
    return db.scalar(
        select(Shift.product)
        .join(Machine, Machine.id == Shift.machine_id)
        .join(DataSource, DataSource.id == Shift.source_id)
        .where(Machine.organization_id == org_id, Machine.external_id == machine_ext, DataSource.kind == "import")
        .order_by(Shift.start.desc(), Shift.id)
        .limit(1)
    )


def get_scenario_version(db: Session, identifier: str) -> ScenarioVersion | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(ScenarioVersion, identifier)


def count_for_org(db: Session, org_id: str) -> int:
    """Число созданных прогонов организации для следующего номера под блокировкой."""
    return db.scalar(select(func.count()).select_from(SimulationRun).where(SimulationRun.organization_id == org_id))


def set_command_lock_timeout(db: Session, timeout: str) -> None:
    """Ограничивает ожидание блокировки только для текущей команды."""
    db.execute(select(func.set_config("lock_timeout", timeout, True)))


def running_cached_ids(db: Session, cached: Collection[str]) -> Sequence[str]:
    """Отбирает действующие прогоны среди идентификаторов локального кеша."""
    return db.scalars(
        select(SimulationRun.id).where(SimulationRun.id.in_(cached), SimulationRun.status == "running")
    ).all()


def runs_for_org(db: Session, org_id: str) -> Sequence[SimulationRun]:
    """Прогоны организации всех типов, новые сверху."""
    return db.scalars(
        select(SimulationRun).where(SimulationRun.organization_id == org_id).order_by(SimulationRun.created_at.desc())
    ).all()


def running_ids(db: Session) -> Sequence[str]:
    """Идентификаторы идущих прогонов в порядке создания."""
    return db.scalars(
        select(SimulationRun.id).where(SimulationRun.status == "running").order_by(SimulationRun.created_at)
    ).all()


def draft_version(db: Session, draft_id: str, version: int) -> ScenarioVersion | None:
    """Ищет конкретную опубликованную версию черновика."""
    return db.scalar(
        select(ScenarioVersion).where(ScenarioVersion.draft_id == draft_id, ScenarioVersion.version == version)
    )


def versions_for_org(db: Session, org_id: str) -> Sequence[ScenarioVersion]:
    """Версии сценариев организации по убыванию времени публикации."""
    return db.scalars(
        select(ScenarioVersion)
        .where(ScenarioVersion.organization_id == org_id)
        .order_by(ScenarioVersion.created_at.desc())
    ).all()


def last_version_number(db: Session, draft_id: str) -> int | None:
    """Номер последней публикации черновика, None до первого выпуска."""
    return db.scalar(select(func.max(ScenarioVersion.version)).where(ScenarioVersion.draft_id == draft_id))


def count_for_version(db: Session, version_id: str) -> int:
    """Число запусков опубликованной версии сценария."""
    return db.scalar(
        select(func.count()).select_from(SimulationRun).where(SimulationRun.scenario_version_id == version_id)
    )


def versions_for_draft(db: Session, draft_id: str) -> Sequence[ScenarioVersion]:
    """Публикации одного черновика по номеру версии."""
    return db.scalars(
        select(ScenarioVersion).where(ScenarioVersion.draft_id == draft_id).order_by(ScenarioVersion.version)
    ).all()


def get_scenario_draft(db: Session, identifier: str) -> ScenarioDraft | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(ScenarioDraft, identifier)


def by_source(db: Session, source_id: str) -> SimulationRun | None:
    """Ищет прогон, чьи виртуальные часы ограничивают данные источника."""
    return db.scalar(select(SimulationRun).where(SimulationRun.source_id == source_id))


def lock_run(db: Session, run_id: str, *, skip_locked: bool = False) -> SimulationRun | None:
    """Строка прогона под FOR UPDATE со свежими значениями из БД (ADR-0015).

    Шаг часов исполнителя и команда пользователя меняют прогон строго по очереди: исполнитель берёт
    строку со skip_locked (занятый командой прогон пропускает до следующего шага), команда ждёт
    окончания текущего шага. populate_existing обновляет уже загруженный объект, иначе устаревшая
    revision дала бы ложный конфликт оптимистической блокировки.
    """
    return db.scalar(
        select(SimulationRun)
        .where(SimulationRun.id == run_id)
        .with_for_update(skip_locked=skip_locked)
        .execution_options(populate_existing=True)
    )


def owned_draft(db: Session, draft_id: str, org_id: str, owner_id: str, *, for_update: bool) -> ScenarioDraft | None:
    """Свой черновик по организации. Команда записи получает свежую строку под блокировкой."""
    query = select(ScenarioDraft).where(
        ScenarioDraft.id == draft_id, ScenarioDraft.organization_id == org_id, ScenarioDraft.owner_id == owner_id
    )
    if for_update:
        query = query.with_for_update().execution_options(populate_existing=True)
    return db.scalar(query)


def create_simulation_run(
    db: Session,
    *,
    organization_id: str,
    source_id: str,
    template_shift_id: str | None = None,
    kind: str,
    engine_version: str,
    speed: float,
    virtual_start: datetime,
    virtual_end: datetime,
    events_total: int,
    last_wall: datetime | None,
    created_by: str,
    scenario_version_id: str | None = None,
    seed: int | None = None,
    start_date: str | None = None,
) -> SimulationRun:
    """Создаёт прогон с его источником, часами и начальным курсором."""
    row = SimulationRun(
        organization_id=organization_id,
        source_id=source_id,
        template_shift_id=template_shift_id,
        kind=kind,
        engine_version=engine_version,
        status="running",
        speed=speed,
        virtual_start=virtual_start,
        virtual_end=virtual_end,
        virtual_now=virtual_start,
        cursor=0,
        events_total=events_total,
        last_wall=last_wall,
        created_by=created_by,
        scenario_version_id=scenario_version_id,
        seed=seed,
        start_date=start_date,
    )
    db.add(row)
    return row


def create_scenario_draft(
    db: Session,
    *,
    organization_id: str,
    owner_id: str,
    description: str,
    spec: dict,
    effects_origin: str,
    validation: dict,
) -> ScenarioDraft:
    """Создаёт черновик сценария с исходными условиями."""
    row = ScenarioDraft(
        organization_id=organization_id,
        owner_id=owner_id,
        description=description,
        spec=spec,
        effects_origin=effects_origin,
        validation=validation,
    )
    db.add(row)
    return row


def create_scenario_version(
    db: Session,
    *,
    organization_id: str,
    draft_id: str,
    version: int,
    spec: dict,
    description: str,
    effects_origin: str,
    created_by: str,
) -> ScenarioVersion:
    """Добавляет неизменяемую опубликованную версию сценария."""
    row = ScenarioVersion(
        organization_id=organization_id,
        draft_id=draft_id,
        version=version,
        spec=spec,
        description=description,
        effects_origin=effects_origin,
        created_by=created_by,
    )
    db.add(row)
    return row
