"""Смены, исходные наблюдения и качество в PostgreSQL. Транзакцией управляет вызывающий код."""

from collections.abc import Collection, Sequence
from datetime import datetime

from sqlalchemy import Row, String, and_, any_, case, distinct, func, literal, select, update
from sqlalchemy.dialects.postgresql import ARRAY, distinct_on
from sqlalchemy.orm import Session, contains_eager

from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import (
    ControllerMessage,
    Cycle,
    PlannedBreak,
    QualitySummary,
    Shift,
    StateObservation,
    StopEvent,
)
from app.db.models.sources import DataSource, RawRecord


def closed_before(db: Session, source_id: str, cutoff: datetime) -> Sequence[Shift]:
    """Смены источника, завершившиеся к отсечке прогноза, в порядке начала."""
    return db.scalars(
        select(Shift).where(Shift.source_id == source_id, Shift.end <= cutoff).order_by(Shift.start, Shift.id)
    ).all()


def average_cycle_durations(db: Session, shift_ids: Collection[str]) -> Sequence[Row]:
    """Средняя длительность циклов отдельно по каждой запрошенной смене."""
    return db.execute(
        select(Cycle.shift_id, func.avg(Cycle.duration_s)).where(Cycle.shift_id.in_(shift_ids)).group_by(Cycle.shift_id)
    ).all()


def get_stop_event(db: Session, identifier: str) -> StopEvent | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(StopEvent, identifier)


def get_shift(db: Session, identifier: str) -> Shift | None:
    """Запись по первичному ключу в текущей сессии."""
    return db.get(Shift, identifier)


def shift_end_record(db: Session, source_id: str, record_key: str) -> str | None:
    """Ищет исходное событие закрытия смены по ключу источника."""
    return db.scalar(
        select(RawRecord.id).where(
            RawRecord.source_id == source_id, RawRecord.schema == "shift_end", RawRecord.record_key == record_key
        )
    )


def states_for_shift(db: Session, shift_id: str) -> Sequence[StateObservation]:
    """Наблюдения состояния станка за смену в порядке начала."""
    return db.scalars(
        select(StateObservation)
        .where(StateObservation.shift_id == shift_id)
        .order_by(StateObservation.start, StateObservation.record_id)
    ).all()


def breaks_for_shift(db: Session, shift_id: str) -> Sequence[PlannedBreak]:
    """Плановые перерывы смены для расчёта доступности."""
    return db.scalars(select(PlannedBreak).where(PlannedBreak.shift_id == shift_id)).all()


def cycles_for_shift(db: Session, shift_id: str) -> Sequence[Cycle]:
    """Принятые циклы смены в порядке исходных номеров."""
    return db.scalars(select(Cycle).where(Cycle.shift_id == shift_id).order_by(Cycle.cycle_no)).all()


def stop_windows(db: Session, shift_ids: Collection[str]) -> Sequence[Row]:
    """Исходные идентификаторы и интервалы остановок смен для сравнения прогона."""
    return db.execute(
        select(StopEvent.shift_id, StopEvent.state_record_id, StopEvent.start, StopEvent.end).where(
            StopEvent.shift_id.in_(shift_ids)
        )
    ).all()


def _shift_ids_array(shift_ids: Collection[str]):
    # История источника может превышать лимит числа параметров одного запроса PostgreSQL.
    return any_(literal(list(shift_ids), ARRAY(String(36))))


def summary_observations(db: Session, shift_ids: Collection[str]):
    """Читает ленты, перерывы и последнюю сводку каждой смены одним запросом на таблицу."""
    selected_ids = _shift_ids_array(shift_ids)
    states = db.scalars(
        select(StateObservation)
        .where(StateObservation.shift_id == selected_ids)
        .order_by(StateObservation.shift_id, StateObservation.start, StateObservation.record_id)
    ).all()
    breaks = db.scalars(select(PlannedBreak).where(PlannedBreak.shift_id == selected_ids)).all()
    quality = db.scalars(
        select(QualitySummary)
        .ext(distinct_on(QualitySummary.shift_id))
        .where(QualitySummary.shift_id == selected_ids)
        .order_by(QualitySummary.shift_id, QualitySummary.revision.desc())
    ).all()
    return states, breaks, quality


def recent_for_machine(db: Session, machine_id: str, source_id: str, limit: int) -> Sequence[Shift]:
    """Последние смены одного станка в источнике. Ограничиваем выборку до загрузки измерений."""
    return db.scalars(
        select(Shift)
        .where(Shift.machine_id == machine_id, Shift.source_id == source_id)
        .order_by(Shift.start.desc(), Shift.external_id.desc())
        .limit(limit)
    ).all()


def latest_for_source(db: Session, source_id: str) -> Shift | None:
    """Последняя открытая в источнике смена по времени начала."""
    return db.scalar(select(Shift).where(Shift.source_id == source_id).order_by(Shift.start.desc()).limit(1))


def latest_imported_for_machine(db: Session, machine_id: str) -> Shift | None:
    """Последняя импортированная смена станка для исходного норматива."""
    return db.scalar(
        select(Shift)
        .join(DataSource, DataSource.id == Shift.source_id)
        .where(Shift.machine_id == machine_id, DataSource.kind == "import")
        .order_by(Shift.start.desc())
        .limit(1)
    )


def last_state(db: Session, shift_id: str) -> StateObservation | None:
    """Последнее наблюдение смены для закрытия интервала следующим переходом."""
    return db.scalar(
        select(StateObservation)
        .where(StateObservation.shift_id == shift_id)
        .order_by(StateObservation.start.desc())
        .limit(1)
    )


def increment_telemetry_revision(db: Session, shift_ids: Collection[str]) -> None:
    """Отмечает принятые изменения один раз для каждой смены в пачке."""
    db.execute(update(Shift).where(Shift.id.in_(shift_ids)).values(telemetry_revision=Shift.telemetry_revision + 1))


def cycle_page_rows(
    db: Session, shift: Shift, *, start: datetime | None, end: datetime | None, cursor: int, limit: int
) -> Sequence[Cycle]:
    """Выбирает циклы по завершению в (start, end]; дополнительная строка обозначает следующую страницу."""
    query = select(Cycle).where(Cycle.shift_id == shift.id, Cycle.cycle_no > cursor)
    if start is not None:
        query = query.where(Cycle.end > start)
    if end is not None:
        query = query.where(Cycle.end <= end)
    return db.scalars(query.order_by(Cycle.cycle_no).limit(limit + 1)).all()


def latest_quality(db: Session, shift: Shift) -> QualitySummary | None:
    """Последняя версия сводки ОТК по смене; None — сводки ещё нет (итоговые показатели неизвестны)."""
    return db.scalar(
        select(QualitySummary)
        .where(QualitySummary.shift_id == shift.id)
        .order_by(QualitySummary.revision.desc())
        .limit(1)
    )


def shift_events(db: Session, shift: Shift) -> list[StopEvent]:
    """Закрытые остановки смены в порядке начала (открытая остановка событием ещё не стала, ADR-0008)."""
    return list(db.scalars(select(StopEvent).where(StopEvent.shift_id == shift.id).order_by(StopEvent.start)))


def stream_observation_limits(
    db: Session, source_id: str, shift_ids: Collection[str]
) -> dict[str, tuple[datetime, bool]]:
    """Время последнего факта и ожидание shift_end для выбранных смен. Лента состояний учитывается отдельно."""
    # Для закрытых смен PostgreSQL пропускает поиск последних наблюдений в ветви CASE.
    open_shift = RawRecord.id.is_(None)
    observed_until = func.greatest(
        Shift.start,
        select(func.max(Cycle.end)).where(Cycle.shift_id == Shift.id).scalar_subquery(),
        select(func.max(ControllerMessage.time)).where(ControllerMessage.shift_id == Shift.id).scalar_subquery(),
        select(func.max(MasterNote.end))
        .where(MasterNote.shift_id == Shift.id, MasterNote.origin == "import")
        .scalar_subquery(),
    )
    rows = db.execute(
        select(Shift.id, case((open_shift, observed_until), else_=Shift.end), open_shift)
        .join(Shift.machine)
        .outerjoin(
            RawRecord,
            and_(
                RawRecord.organization_id == Shift.organization_id,
                RawRecord.source_id == Shift.source_id,
                RawRecord.schema == "shift_end",
                RawRecord.record_key == Machine.external_id + "|" + Shift.external_id,
            ),
        )
        .where(Shift.source_id == source_id, Shift.id == _shift_ids_array(shift_ids))
    )
    return {shift_id: (as_of, awaiting) for shift_id, as_of, awaiting in rows}


def visible_shifts(
    db: Session, org_id: str, source_id: str, machine_ids: set[str], until: datetime | None = None
) -> Sequence[Shift]:
    """Смены выбранного источника по доступным станкам. Отсечка ограничивает историю для прогноза."""
    if not machine_ids:
        return []
    query = (
        select(Shift)
        .join(Shift.machine)
        .options(contains_eager(Shift.machine))
        .where(Shift.organization_id == org_id, Shift.source_id == source_id, Machine.external_id.in_(machine_ids))
        .order_by(Shift.start, Shift.external_id)
    )
    if until is not None:
        query = query.where(Shift.end <= until)
    return db.scalars(query).all()


def source_signal_gaps(db: Session, source_id: str, machine_ids: set[str]) -> tuple[Row, Sequence[Shift]]:
    """Количество смен и станков источника и смены с потерей связи в указанной области."""
    shifts = select(Shift).join(Shift.machine).where(Shift.source_id == source_id, Machine.external_id.in_(machine_ids))
    totals = db.execute(shifts.with_only_columns(func.count(Shift.id), func.count(distinct(Shift.machine_id)))).one()
    has_gap = (
        select(StateObservation.id)
        .where(StateObservation.shift_id == Shift.id, StateObservation.state == "NO_SIGNAL")
        .exists()
    )
    return totals, db.scalars(shifts.where(has_gap).order_by(Shift.start, Shift.id)).all()


def stream_shift_and_fact(
    db: Session, source_id: str, machine_id: str, shift_key: str, *, cycle_no: int | None, break_start: datetime | None
) -> tuple[Shift | None, bool]:
    """Определяет смену и конфликт номера цикла или начала перерыва в одном снимке БД."""
    query = select(Shift).where(
        Shift.source_id == source_id, Shift.machine_id == machine_id, Shift.external_id == shift_key
    )
    if cycle_no is not None:
        fact = select(Cycle.id).where(Cycle.shift_id == Shift.id, Cycle.cycle_no == cycle_no)
    elif break_start is not None:
        fact = select(PlannedBreak.id).where(PlannedBreak.shift_id == Shift.id, PlannedBreak.start == break_start)
    else:
        return db.scalar(query), False
    row = db.execute(query.add_columns(fact.exists())).one_or_none()
    return (row[0], row[1]) if row else (None, False)


def shift_ids_for_source(db: Session, org_id: str, source_id: str) -> dict[tuple[str, str], str]:
    """Идентификаторы смен по паре внешний станок и внешняя смена в рамках источника."""
    query = (
        select(Machine.external_id, Shift.external_id, Shift.id)
        .join(Machine, Shift.machine_id == Machine.id)
        .where(Shift.organization_id == org_id, Shift.source_id == source_id)
    )
    return {(machine_ext, shift_ext): shift_id for machine_ext, shift_ext, shift_id in db.execute(query)}


def create_shift(
    db: Session,
    *,
    organization_id: str,
    source_id: str,
    machine_id: str,
    external_id: str,
    product: str,
    start: datetime,
    end: datetime,
    planned_seconds: int,
    ideal_cycle_s: float,
    active_cavities: int,
    target_good: int,
) -> Shift:
    """Записывает смену и исходные параметры задания."""
    row = Shift(
        organization_id=organization_id,
        source_id=source_id,
        machine_id=machine_id,
        external_id=external_id,
        product=product,
        start=start,
        end=end,
        planned_seconds=planned_seconds,
        ideal_cycle_s=ideal_cycle_s,
        active_cavities=active_cavities,
        target_good=target_good,
    )
    db.add(row)
    return row


def create_state_observation(
    db: Session, *, shift_id: str, record_id: str, start: datetime, end: datetime | None, state: str
) -> StateObservation:
    """Сохраняет наблюдение состояния с известной на момент приёма границей."""
    row = StateObservation(
        shift_id=shift_id,
        record_id=record_id,
        start=start,
        end=end,
        state=state,
    )
    db.add(row)
    return row


def create_stop_event(
    db: Session,
    *,
    organization_id: str,
    source_id: str,
    shift_id: str,
    state_record_id: str,
    start: datetime,
    end: datetime,
) -> StopEvent:
    """Регистрирует закрытый интервал остановки для разбора мастером."""
    row = StopEvent(
        organization_id=organization_id,
        source_id=source_id,
        shift_id=shift_id,
        state_record_id=state_record_id,
        start=start,
        end=end,
    )
    db.add(row)
    return row


def create_cycle(
    db: Session, *, shift_id: str, cycle_no: int, end: datetime, duration_s: float, produced: int
) -> Cycle:
    """Записывает завершённый цикл в текущую смену."""
    row = Cycle(
        shift_id=shift_id,
        cycle_no=cycle_no,
        end=end,
        duration_s=duration_s,
        produced=produced,
    )
    db.add(row)
    return row


def create_controller_message(
    db: Session, *, shift_id: str, record_id: str, time: datetime, message: str
) -> ControllerMessage:
    """Сохраняет сообщение контроллера и его исходный идентификатор."""
    row = ControllerMessage(
        shift_id=shift_id,
        record_id=record_id,
        time=time,
        message=message,
    )
    db.add(row)
    return row


def create_quality_summary(db: Session, *, shift_id: str, scope: str, produced: int, rejected: int) -> QualitySummary:
    """Сохраняет поступивший факт качества для смены."""
    row = QualitySummary(
        shift_id=shift_id,
        scope=scope,
        produced=produced,
        rejected=rejected,
    )
    db.add(row)
    return row


def create_planned_break(db: Session, *, shift_id: str, start: datetime, end: datetime) -> PlannedBreak:
    """Записывает согласованный интервал перерыва."""
    row = PlannedBreak(
        shift_id=shift_id,
        start=start,
        end=end,
    )
    db.add(row)
    return row
