"""Поиск по производству. SQL применяет область каждого типа до сортировки, подсчёта и пагинации."""

from collections.abc import Sequence

from sqlalchemy import Row, and_, case, exists, func, literal, literal_column, or_, select, true, tuple_, union_all
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session, aliased

from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, Shift, StopEvent
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource

# Константа в SQL совпадает с выражением GIN-индекса даже при использовании prepared statements.
RUSSIAN = literal_column("'pg_catalog.russian'::regconfig")
TEXT_FIELDS = {"title", "name", "product", "message", "note"}
RU_UPPER = literal_column("'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ'")
RU_LOWER = literal_column("'абвгдеёжзийклмнопрстуфхцчшщъыьэюя'")
NATIVE_LOWER = literal_column("lower('Ё') = 'ё'")
NATIVE_FTS = literal_column(
    "to_tsvector('pg_catalog.russian'::regconfig, 'НАСОСЫ') = to_tsvector('pg_catalog.russian'::regconfig, 'насосы')"
)


def _fold(value):
    """В локали C lower() меняет только латиницу. В обычной базе остаётся выражение триграммного индекса."""
    lowered = func.lower(value)
    return case((NATIVE_LOWER, lowered), else_=func.translate(lowered, RU_UPPER, RU_LOWER))


def _document(value):
    """Словарь Windows может получать прописные буквы даже при включённой ICU-сортировке базы."""
    return case((NATIVE_FTS, value), else_=_fold(value))


def _field_hits(base, term, kind, object_id, title, machine, source, fields, *, offset=0, witness=None):
    """Отдельная ветвь на поле позволяет планировщику применить его индекс до объединения объектов."""
    pattern = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    for priority, (name, value) in enumerate(fields, start=offset):
        folded = _fold(value)
        match = folded.like(_fold("%" + pattern + "%"), escape="\\")
        ranks = [(folded == _fold(term), 0 if priority == 0 else 1)]
        if priority == 0:
            ranks.append((folded.like(_fold(pattern + "%"), escape="\\"), 2))
        ranks.append((match, 3))
        score = literal(0.0)
        if name in TEXT_FIELDS and all(word.isalpha() for word in term.split()):
            vector = func.to_tsvector(RUSSIAN, _document(value))
            words = func.plainto_tsquery(RUSSIAN, _document(term))
            match = or_(match, vector.bool_op("@@")(words))
            score = func.ts_rank_cd(vector, words)
        yield base.with_only_columns(
            literal(kind).label("kind"),
            object_id.label("id"),
            title.label("title"),
            machine.label("machine"),
            source.label("source"),
            literal(name).label("matched_field"),
            value.label("matched_text"),
            case(*ranks, else_=4).label("rank"),
            score.label("score"),
            literal(priority).label("priority"),
            (witness if witness is not None else object_id).label("witness"),
            maintain_column_froms=True,
        ).where(match)


def _event_fields(base, term, shifts, machine):
    """Условие интервала и актуальная ревизия заметки совпадают с правилами карточки остановки."""
    columns = (term, "event", StopEvent.id, StopEvent.state_record_id, machine, shifts.c.slug)
    yield from _field_hits(base, *columns, [("event", StopEvent.state_record_id), ("shift", shifts.c.external_id)])
    messages = base.join(
        ControllerMessage,
        and_(
            ControllerMessage.shift_id == StopEvent.shift_id,
            ControllerMessage.time >= StopEvent.start,
            ControllerMessage.time < StopEvent.end,
        ),
    )
    yield from _field_hits(
        messages, *columns, [("message", ControllerMessage.message)], offset=2, witness=ControllerMessage.id
    )
    newer = aliased(MasterNote)
    notes = base.join(
        MasterNote,
        and_(
            MasterNote.shift_id == StopEvent.shift_id,
            MasterNote.start < StopEvent.end,
            MasterNote.end > StopEvent.start,
        ),
    ).where(
        ~exists().where(
            newer.shift_id == MasterNote.shift_id,
            newer.record_id == MasterNote.record_id,
            newer.revision > MasterNote.revision,
        )
    )
    yield from _field_hits(notes, *columns, [("note", MasterNote.comment)], offset=3, witness=MasterNote.id)


def _candidates(org_id: str, scopes: dict[str, set[str]], term: str, source: str | None):
    sources = select(DataSource.id, DataSource.slug).where(DataSource.organization_id == org_id)
    sources = (
        sources.where(DataSource.slug == source, DataSource.kind != "demo")
        if source
        else sources.where(DataSource.kind == "import")
    )
    sources = sources.cte("search_sources")
    # У импортов часов нет. Синтетические факты видны до опубликованного виртуального времени.
    shifts = (
        select(Shift.id, Shift.external_id, Shift.product, Shift.machine_id, sources.c.slug, SimulationRun.virtual_now)
        .join(sources, sources.c.id == Shift.source_id)
        .outerjoin(SimulationRun, SimulationRun.source_id == Shift.source_id)
        .where(
            Shift.organization_id == org_id,
            or_(SimulationRun.virtual_now.is_(None), Shift.start <= SimulationRun.virtual_now),
        )
        .cte("search_shifts")
    )
    for kind, allowed in scopes.items():
        machine = Machine.external_id
        if kind == "scenario":
            machine = ScenarioVersion.spec["machine_id"].as_string()
            name = ScenarioVersion.spec["name"].as_string()
            base = (
                select()
                .select_from(ScenarioVersion)
                .where(ScenarioVersion.organization_id == org_id, machine.in_(allowed))
            )
            if source:
                base = base.where(
                    exists(
                        select(SimulationRun.id)
                        .join(sources, sources.c.id == SimulationRun.source_id)
                        .where(SimulationRun.scenario_version_id == ScenarioVersion.id)
                    )
                )
            yield from _field_hits(
                base,
                term,
                kind,
                ScenarioVersion.id,
                name,
                machine,
                literal(source),
                [("name", name), ("version_id", ScenarioVersion.id), ("machine", machine)],
            )
            continue
        base = select().select_from(Machine).where(Machine.organization_id == org_id, machine.in_(allowed))
        if kind == "machine":
            source_map = (
                select(shifts.c.machine_id, func.min(shifts.c.slug).label("source"))
                .group_by(shifts.c.machine_id)
                .subquery()
            )
            base = base.join(source_map, source_map.c.machine_id == Machine.id, isouter=source is None)
            yield from _field_hits(
                base,
                term,
                kind,
                Machine.id,
                Machine.title,
                machine,
                source_map.c.source,
                [("machine", machine), ("title", Machine.title)],
            )
            continue
        base = base.join(shifts, shifts.c.machine_id == Machine.id)
        if kind == "shift":
            yield from _field_hits(
                base,
                term,
                kind,
                shifts.c.id,
                shifts.c.external_id + " · " + shifts.c.product,
                machine,
                shifts.c.slug,
                [("shift", shifts.c.external_id), ("product", shifts.c.product), ("machine", machine)],
            )
        else:
            base = base.join(StopEvent, StopEvent.shift_id == shifts.c.id).where(
                or_(shifts.c.virtual_now.is_(None), StopEvent.end <= shifts.c.virtual_now)
            )
            yield from _event_fields(base, term, shifts, machine)


def search_page(
    db: Session,
    org_id: str,
    scopes: dict[str, set[str]],
    *,
    term: str,
    source: str | None,
    cursor: str | None,
    limit: int,
) -> Sequence[Row]:
    """Ранжирует видимые объекты и считает совпадения в одном снимке со страницей."""
    candidates = list(_candidates(org_id, scopes, term, source))
    matches = union_all(*candidates).subquery("field_matches")
    m = matches.c
    # Объект может совпасть по нескольким полям и свидетельствам. Выбираем одно лучшее объяснение.
    hits = (
        select(m.kind, m.id, m.title, m.machine, m.source, m.matched_field, m.matched_text, m.rank, m.score)
        .ext(distinct_on(m.kind, m.id))
        .order_by(m.kind, m.id, m.rank, m.score.desc(), m.priority, m.witness)
        .cte("search_hits")
    )
    h = hits.c
    grouped = select(h.kind, func.count().label("n")).group_by(h.kind).subquery()
    stats = select(func.json_object_agg(grouped.c.kind, grouped.c.n).label("counts")).subquery()
    order = (h.rank, -h.score, h.kind, h.id)
    page = select(hits)
    visible = literal(True)
    if cursor:
        kind, object_id = cursor.split(".", 1)
        anchor = select(*order).where(h.kind == kind, h.id == object_id).cte("cursor_hit")
        visible = exists(select(1).select_from(anchor))
        page = page.where(tuple_(*order) > select(*anchor.c).scalar_subquery())
    page = page.order_by(*order).limit(limit + 1).subquery("page")
    p = page.c
    # Выдержку формируем только для страницы. ts_headline выбирает фрагмент по словоформам.
    start = func.greatest(1, func.strpos(_fold(p.matched_text), _fold(term)) - min(40, 200 - len(term)))
    fragment = func.ts_headline(
        RUSSIAN,
        _document(p.matched_text),
        func.plainto_tsquery(RUSSIAN, _document(term)),
        "StartSel=, StopSel=, MaxFragments=1, MaxWords=22, MinWords=4",
    )
    # Совпадение ищется без регистра, но в выдержке сохраняется исходное написание свидетельства.
    fragment_start = func.nullif(func.strpos(_document(p.matched_text), fragment), 0)
    snippet = case(
        (p.rank < 4, func.substr(p.matched_text, start, 200)),
        else_=func.left(
            func.coalesce(func.substr(p.matched_text, fragment_start, func.length(fragment)), fragment), 200
        ),
    )
    # Даже пустая страница несёт счётчики и результат проверки курсора из того же набора совпадений.
    return db.execute(
        select(
            stats.c.counts,
            visible.label("visible"),
            p.kind,
            p.id,
            p.title,
            p.machine,
            p.source,
            p.matched_field,
            snippet.label("snippet"),
        )
        .select_from(stats.outerjoin(page, true()))
        .order_by(p.rank, p.score.desc(), p.kind, p.id)
    ).all()
