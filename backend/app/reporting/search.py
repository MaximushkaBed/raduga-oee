"""Поиск по производству. SQL применяет область каждого типа до сортировки, подсчёта и пагинации."""

from urllib.parse import quote, urlencode

from sqlalchemy.orm import Session

from app.accounts.auth import OrgContext
from app.core.errors import forbidden, not_found
from app.db.crud import search as search_crud
from app.reporting.schemas import SearchQuery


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
    permissions = {
        "machine": "production.read",
        "shift": "production.read",
        "event": "evidence.read",
        "scenario": "scenarios.read",
    }
    if not any(ctx.can_any(p) for p in permissions.values()):
        raise forbidden("Нет доступа к поиску по производству.")
    scopes = {}
    for kind, permission in permissions.items():
        if query.kind and kind != query.kind:
            continue
        allowed = ctx.machines_with(permission)
        if query.machine:
            allowed &= {query.machine}
        if allowed:
            scopes[kind] = allowed
    counts = {}
    data = {"items": [], "counts": counts, "total": 0, "next_cursor": None}
    if not scopes:
        if query.cursor:
            raise not_found("Результат поиска не найден.")
        return {"data": data}
    rows = search_crud.search_page(
        db, ctx.org.id, scopes, term=query.q, source=query.source, cursor=query.cursor, limit=query.limit
    )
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
