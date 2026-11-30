"""Поиск по производству. SQL применяет область каждого типа до сортировки, подсчёта и пагинации."""

from urllib.parse import quote, urlencode

from sqlalchemy import case, exists, func, literal, or_, select, tuple_, union_all
from sqlalchemy.orm import Session, aliased

from app.accounts.auth import OrgContext
from app.core.errors import forbidden, not_found
from app.db.models.equipment import Machine
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, Shift, StopEvent
from app.db.models.simulation import ScenarioVersion, SimulationRun
from app.db.models.sources import DataSource
from app.reporting.schemas import SearchQuery


def _contains(value, term):
    # strpos ищет буквальную подстроку, в том числе символы % и _ в кодах станков.
    return func.strpos(func.lower(value), func.lower(term)) > 0


def _hits(base, term, kind, object_id, title, machine, source, fields):
    """Первым проверяем внешний код, далее разрешённые названия или текст свидетельства."""
    conditions = [(name, value, _contains(value, term)) for name, value in fields]
    matched_text = case(*[(match, value) for _, value, match in conditions])
    return base.with_only_columns(
        literal(kind).label("kind"),
        object_id.label("id"),
        title.label("title"),
        machine.label("machine"),
        source.label("source"),
        case(*[(match, name) for name, _, match in conditions]).label("matched_field"),
        matched_text.label("matched_text"),
        case((func.lower(fields[0][1]) == func.lower(term), 0), else_=1).label("rank"),
        maintain_column_froms=True,
    ).where(or_(*(match for _, _, match in conditions)))


def _event_text(term):
    """Та же привязка к интервалу и действующей версии заметки, что в карточке остановки."""
    message = (
        select(ControllerMessage.message)
        .where(
            ControllerMessage.shift_id == StopEvent.shift_id,
            ControllerMessage.time >= StopEvent.start,
            ControllerMessage.time < StopEvent.end,
            _contains(ControllerMessage.message, term),
        )
        .order_by(ControllerMessage.time, ControllerMessage.record_id)
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )
    newer = aliased(MasterNote)
    superseded = exists().where(
        newer.shift_id == MasterNote.shift_id,
        newer.record_id == MasterNote.record_id,
        newer.revision > MasterNote.revision,
    )
    note = (
        select(MasterNote.comment)
        .where(
            MasterNote.shift_id == StopEvent.shift_id,
            MasterNote.start < StopEvent.end,
            MasterNote.end > StopEvent.start,
            ~superseded,
            _contains(MasterNote.comment, term),
        )
        .order_by(MasterNote.start, MasterNote.record_id)
        .limit(1)
        .correlate(StopEvent)
        .scalar_subquery()
    )
    return [("message", message), ("note", note)]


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
            yield _hits(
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
            yield _hits(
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
            yield _hits(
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
            yield _hits(
                base,
                query.q,
                kind,
                StopEvent.id,
                StopEvent.state_record_id,
                machine,
                shifts.c.slug,
                [("event", StopEvent.state_record_id), ("shift", shifts.c.external_id), *_event_text(query.q)],
            )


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
    hits = union_all(*candidates).subquery()
    counts.update(dict(db.execute(select(hits.c.kind, func.count()).group_by(hits.c.kind)).all()))
    data["total"] = sum(counts.values())
    ordered = (hits.c.rank, hits.c.kind, hits.c.id)
    # Окно включает весь найденный запрос даже в конце длинной заметки. Полный текст
    # за пределы PostgreSQL не выходит.
    snippet_start = func.greatest(
        1, func.strpos(func.lower(hits.c.matched_text), func.lower(query.q)) - min(40, 200 - len(query.q))
    )
    page = select(
        hits.c.kind,
        hits.c.id,
        hits.c.title,
        hits.c.machine,
        hits.c.source,
        hits.c.matched_field,
        func.substr(hits.c.matched_text, snippet_start, 200).label("snippet"),
    )
    if query.cursor:
        kind, object_id = query.cursor.split(".", 1)
        anchor = db.execute(select(*ordered).where(hits.c.kind == kind, hits.c.id == object_id)).one_or_none()
        if anchor is None:
            raise not_found("Результат поиска не найден.")
        page = page.where(tuple_(*ordered) > tuple_(*anchor))
    rows = db.execute(page.order_by(*ordered).limit(query.limit + 1)).all()
    data["items"] = [{**row._mapping, "link": _link(row)} for row in rows[: query.limit]]
    if len(rows) > query.limit:
        last = rows[query.limit - 1]
        data["next_cursor"] = f"{last.kind}.{last.id}"
    return {"data": data}
