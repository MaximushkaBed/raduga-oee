"""Поиск общей шапки на PostgreSQL. Область действует на ссылки, выдержки и счётчики."""

from urllib.parse import parse_qs, urlsplit

import pytest

ORG = "/api/v1/organizations/raduga-demo"
URL = ORG + "/search"


def search(client, q, **filters):
    response = client.get(URL, params={"q": q, **filters})
    response.raise_for_status()
    return response.json()["data"]


def test_source_scoped_pages_and_links(as_user):
    client = as_user("sergey")
    first = search(client, "  s01 ", source="training-01", limit=1)
    assert first["counts"] == {"shift": 1, "event": 2} and first["total"] == 3
    assert first["items"][0]["kind"] == "shift"
    items = list(first["items"])
    cursor = first["next_cursor"]
    while cursor:
        page = search(client, "s01", source="training-01", cursor=cursor, limit=1)
        assert page["counts"] == first["counts"]
        items.extend(page["items"])
        cursor = page["next_cursor"]
    assert len({row["id"] for row in items}) == 3
    for row in items:
        assert row["source"] == "training-01" and row["machine"] == "TPA-01"
        path = urlsplit(row["link"])
        assert path.path.endswith(row["id"]) and parse_qs(path.query)["source"] == ["training-01"]
    machine = search(client, "TPA-01", kind="machine", source="training-01")["items"][0]
    assert parse_qs(urlsplit(machine["link"]).query) == {"machine": ["TPA-01"], "source": ["training-01"]}
    assert search(client, "гидронасоса", source="training-01", kind="event", machine="TPA-02")["items"]
    assert search(client, "%_")["total"] == 0


def test_hidden_machine_and_foreign_cursor_never_disclose_evidence(as_user):
    reader, operator = as_user("sergey"), as_user("dmitry")
    visible = search(reader, "ГИДРОНАСОСА", machine="TPA-02")
    assert visible["items"] and all(row["matched_field"] == "message" for row in visible["items"])
    event = next(row for row in visible["items"] if row["title"] == "S10-D2")
    assert "гидронасоса" in event["snippet"].lower()
    note = search(reader, "Связь с аварией не подтверждена", machine="TPA-02")
    assert any(row["id"] == event["id"] and row["matched_field"] == "note" for row in note["items"])
    empty = {"items": [], "counts": {}, "total": 0, "next_cursor": None}
    for q in ("S10", "ГИДРОНАСОСА", "Связь с аварией", "TPA-02"):
        assert search(operator, q, machine="TPA-02") == empty
    assert operator.get(URL, params={"q": "ГИДРОНАСОСА", "cursor": "event." + event["id"]}).status_code == 404
    assert as_user("alexey").get(URL, params={"q": "S01"}).status_code == 403
    assert search(reader, "S01", source="nonexistent") == empty


def test_published_scenario_and_source_selection(as_user):
    master = as_user("sergey")
    name = "Поисковый сценарий"
    draft = master.post(
        ORG + "/scenario-drafts", json={"name": name, "machine_id": "TPA-01", "duration_days": 2}
    ).json()
    assert search(master, name)["total"] == 0
    version = master.post(f"{ORG}/scenario-drafts/{draft['id']}/publish").json()["version_id"]
    hit = search(master, name, kind="scenario")["items"][0]
    assert hit["id"] == version and parse_qs(urlsplit(hit["link"]).query) == {"version": [version]}
    assert search(master, name, source="training-01")["total"] == 0
    run = master.post(f"{ORG}/scenarios/{version}/runs", json={"speed": 1, "seed": 42}).json()
    explicit = search(master, name, kind="scenario", source=run["source"]["slug"])
    assert explicit["total"] == 1 and explicit["items"][0]["id"] == version


@pytest.mark.parametrize(
    "params", [{"q": "   "}, {"q": "s", "limit": 0}, {"q": "s", "kind": "private"}, {"q": "s", "cursor": "bad"}]
)
def test_invalid_search_returns_request_id(as_user, params):
    response = as_user("sergey").get(URL, params=params)
    assert response.status_code == 422 and response.json()["request_id"] == response.headers["X-Request-ID"]


def test_revision_changes_search_and_snippet_contains_match(as_user):
    operator = as_user("dmitry")
    event = operator.get(ORG + "/events", params={"source": "training-01"}).json()["data"][0]
    comment = "Пояснение. " * 25 + "длиннаяконтрольнаястрока"
    note = operator.post(
        ORG + "/notes",
        json={"shift_id": event["shift_id"], "start": event["start"], "end": event["end"], "comment": comment},
    )
    note.raise_for_status()
    hits = search(operator, "длиннаяконтрольнаястрока", kind="event")["items"]
    assert len(hits) == 1 and "длиннаяконтрольнаястрока" in hits[0]["snippet"] and len(hits[0]["snippet"]) <= 200
    operator.post(
        ORG + "/notes/" + note.json()["note_id"] + "/revisions",
        json={"expected_revision": 1, "comment": "Исправленноенаблюдение"},
    ).raise_for_status()
    assert search(operator, "длиннаяконтрольнаястрока")["total"] == 0
    updated = search(operator, "исправленноенаблюдение")["items"]
    assert len(updated) == 1 and updated[0]["id"] == event["id"]


def test_cursor_rechecks_current_scope(as_user):
    from sqlalchemy import select

    from app.db.models.accounts import Membership, Organization, RoleAssignment, User
    from app.db.session import session_factory

    operator = as_user("dmitry")
    before = search(operator, "S01", limit=1)
    assert before["next_cursor"] and before["total"] >= 2
    with session_factory().begin() as db:
        grant = db.scalars(
            select(RoleAssignment)
            .join(Membership)
            .join(User)
            .join(Organization, Membership.organization_id == Organization.id)
            .where(User.username == "dmitry", Organization.slug == "raduga-demo", RoleAssignment.role == "operator")
        ).one()
        key, previous = grant.id, grant.scope_ids
        grant.scope_ids = ["TPA-02"]
    try:
        assert search(operator, "S01")["total"] == 0
        assert operator.get(URL, params={"q": "S01", "cursor": before["next_cursor"]}).status_code == 404
    finally:
        with session_factory().begin() as db:
            db.get(RoleAssignment, key).scope_ids = previous


def test_russian_word_forms_rank_and_current_note(as_user):
    operator = as_user("dmitry")
    events = operator.get(ORG + "/events", params={"source": "training-01"}).json()["data"]
    left, right = events[:2]
    for event, comment in [(left, "Проверка аварийного резервного насоса"), (right, "Аварийный насос выключен")]:
        operator.post(
            ORG + "/notes",
            json={"shift_id": event["shift_id"], "start": event["start"], "end": event["end"], "comment": comment},
        ).raise_for_status()
    filters = {"kind": "event", "source": "training-01", "machine": "TPA-01", "limit": 1}
    first = search(operator, "аварийный насос", **filters)
    assert first["counts"] == {"event": 2} and first["items"][0]["id"] == right["id"]
    upper = search(operator, "АВАРИЙНЫЙ НАСОС", **filters)
    assert upper == first
    second = search(operator, "аварийный насос", cursor=first["next_cursor"], **filters)
    assert second["items"][0]["id"] == left["id"] and "насоса" in second["items"][0]["snippet"]
    assert second["next_cursor"] is None
    assert search(operator, "насос резервный", **filters)["items"][0]["id"] == left["id"]
    assert search(operator, "аварийный % насос", **filters)["total"] == 0


def test_literal_symbols_and_last_cursor_share_one_result_set(as_user):
    from sqlalchemy import event as sql_events

    from app.db.session import engine

    client = as_user("sergey")
    stop = client.get(ORG + "/events", params={"source": "training-01"}).json()["data"][0]
    phrase = r"датчик%_\контроль"
    client.post(
        ORG + "/notes",
        json={"shift_id": stop["shift_id"], "start": stop["start"], "end": stop["end"], "comment": phrase},
    ).raise_for_status()
    hit = search(client, phrase)["items"][0]
    assert hit["id"] == stop["id"] and hit["snippet"] == phrase
    assert search(client, r"датчик%X\контроль")["total"] == 0
    selects = []

    def count_reads(conn, cursor, statement, parameters, context, many):
        if "stop_events" in statement:
            selects.append(statement)

    sql_events.listen(engine(), "before_cursor_execute", count_reads)
    try:
        after = search(client, phrase, cursor="event." + stop["id"])
    finally:
        sql_events.remove(engine(), "before_cursor_execute", count_reads)
    assert after == {"items": [], "counts": {"event": 1}, "total": 1, "next_cursor": None}
    assert len(selects) == 1
