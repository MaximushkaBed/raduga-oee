"""Поиск по производству. SQL применяет область каждого типа до сортировки, подсчёта и пагинации."""

from urllib.parse import quote, urlencode

from sqlalchemy import and_, case, exists, func, literal, literal_column, or_, select, true, tuple_, union_all
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session, aliased

from app.accounts.auth import OrgContext
from app.core.errors import forbidden, not_found
from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, Shift, StopEvent
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource
from app.reporting.schemas import SearchQuery

# Константа в SQL совпадает с выражением GIN-индекса даже при использовании prepared statements.
RUSSIAN = literal_column("'pg_catalog.russian'::regconfig")
TEXT_FIELDS = {"title", "name", "product", "message", "note"}


def _field_hits(base, term, kind, object_id, title, machine, source, fields, *, offset=0, witness=None):
    """Отдельная ветвь на поле позволяет планировщику применить его индекс до объединения объектов."""
    pattern = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    for priority, (name, value) in enumerate(fields, start=offset):
        folded = func.lower(value)
        match = folded.like(func.lower("%" + pattern + "%"), escape="\\")
        ranks = [(folded == func.lower(term), 0 if priority == 0 else 1)]
        if priority == 0:
            ranks.append((folded.like(func.lower(pattern + "%"), escape="\\"), 2))
        ranks.append((match, 3))
        score = literal(0.0)
        if name in TEXT_FIELDS and all(word.isalpha() for word in term.split()):
            vector = func.to_tsvector(RUSSIAN, value)
            words = func.plainto_tsquery(RUSSIAN, term)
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


def _candidates(ctx: OrgContext, query: SearchQuery):
    permissions = {
        "machine": "production.read",
        "shift": "production.read",
        "event": "evidence.read",
        "scenario": "scenarios.read",
    }
    if not any(ctx.can_any(p) for p in permissions.values()):
        raise forbidden("Нет доступа к поиску по производству.")
    sources = select(DataSource.id, DataSource.slug).where(DataSource.organization_id == ctx.org.id)
    sources = (
        sources.where(DataSource.slug == query.source, DataSource.kind != "demo")
        if query.source
        else sources.where(DataSource.kind == "import")
    )
    sources = sources.cte("search_sources")
    # У импортов часов нет. Синтетические факты видны до опубликованного виртуального времени.
    shifts = (
        select(Shift.id, Shift.external_id, Shift.product, Shift.machine_id, sources.c.slug, SimulationRun.virtual_now)
        .join(sources, sources.c.id == Shift.source_id)
        .outerjoin(SimulationRun, SimulationRun.source_id == Shift.source_id)
        .where(
            Shift.organization_id == ctx.org.id,
            or_(SimulationRun.virtual_now.is_(None), Shift.start <= SimulationRun.virtual_now),
        )
        .cte("search_shifts")
    )
    for kind, permission in permissions.items():
        if query.kind and query.kind != kind:
            continue
        allowed = ctx.machines_with(permission)
        if query.machine:
            allowed &= {query.machine}
        if not allowed:
            continue
        machine = Machine.external_id
        if kind == "scenario":
            machine = ScenarioVersion.spec["machine_id"].as_string()
            name = ScenarioVersion.spec["name"].as_string()
            base = (
                select()
                .select_from(ScenarioVersion)
                .where(ScenarioVersion.organization_id == ctx.org.id, machine.in_(allowed))
            )
            if query.source:
                base = base.where(
                    exists(
                        select(SimulationRun.id)
                        .join(sources, sources.c.id == SimulationRun.source_id)
                        .where(SimulationRun.scenario_version_id == ScenarioVersion.id)
                    )
                )
            yield from _field_hits(
                base,
                query.q,
                kind,
                ScenarioVersion.id,
                name,
                machine,
                literal(query.source),
                [("name", name), ("version_id", ScenarioVersion.id), ("machine", machine)],
            )
            continue
        base = select().select_from(Machine).where(Machine.organization_id == ctx.org.id, machine.in_(allowed))
        if kind == "machine":
            source_map = (
                select(shifts.c.machine_id, func.min(shifts.c.slug).label("source"))
                .group_by(shifts.c.machine_id)
                .subquery()
            )
            base = base.join(source_map, source_map.c.machine_id == Machine.id, isouter=query.source is None)
            yield from _field_hits(
                base,
                query.q,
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
                query.q,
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
            yield from _event_fields(base, query.q, shifts, machine)


def _link(row):
    source = {"source": row.source} if row.source else {}
    if row.kind == "machine":
        return "/shifts?" + urlencode({**source, "machine": row.machine})
    if row.kind == "scenario":
        return "/scenarios?" + urlencode({**source, "version": row.id})
    prefix = "/events/" if row.kind == "event" else "/shifts/"
    return prefix + quote(row.id, safe="") + "?" + urlencode(source)


def search(db: Session, ctx: OrgContext, query: SearchQuery) -> dict:
    """Курсор, счётчики и страница видят одну ревизию прав и объектов в транзакции чтения."""
    candidates = list(_candidates(ctx, query))
    counts = {}
    data = {"items": [], "counts": counts, "total": 0, "next_cursor": None}
    if not candidates:
        if query.cursor:
            raise not_found("Результат поиска не найден.")
        return {"data": data}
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
    if query.cursor:
        kind, object_id = query.cursor.split(".", 1)
        anchor = select(*order).where(h.kind == kind, h.id == object_id).cte("cursor_hit")
        visible = exists(select(1).select_from(anchor))
        page = page.where(tuple_(*order) > select(*anchor.c).scalar_subquery())
    page = page.order_by(*order).limit(query.limit + 1).subquery("page")
    p = page.c
    # Выдержку формируем только для страницы. ts_headline выбирает фрагмент по словоформам.
    start = func.greatest(1, func.strpos(func.lower(p.matched_text), func.lower(query.q)) - min(40, 200 - len(query.q)))
    snippet = case(
        (p.rank < 4, func.substr(p.matched_text, start, 200)),
        else_=func.left(
            func.ts_headline(
                RUSSIAN,
                p.matched_text,
                func.plainto_tsquery(RUSSIAN, query.q),
                "StartSel=, StopSel=, MaxFragments=1, MaxWords=22, MinWords=4",
            ),
            200,
        ),
    )
    # Даже пустая страница несёт счётчики и результат проверки курсора из того же набора совпадений.
    rows = db.execute(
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
    if not rows[0].visible:
        raise not_found("Результат поиска не найден.")
    counts.update(rows[0].counts or {})
    data["total"] = sum(counts.values())
    for row in rows[: query.limit]:
        if row.id is not None:
            data["items"].append(
                {
                    key: row._mapping[key]
                    for key in ("kind", "id", "title", "machine", "source", "matched_field", "snippet")
                }
                | {"link": _link(row)}
            )
    if len(rows) > query.limit:
        last = rows[query.limit - 1]
        data["next_cursor"] = f"{last.kind}.{last.id}"
    return {"data": data}
