"""Экран 04: эпизод замедления (D09, A03), наблюдения мастера и их версии (A10, R13)."""

from datetime import datetime, timedelta

import pytest

ORG = "/api/v1/organizations/raduga-demo"


def _shift(c, external_id="S01"):
    return next(
        s
        for s in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"]
        if s["external_id"] == external_id
    )["id"]


def test_first_episode_numbers(as_user, capture_sql):
    c = as_user("sergey")
    url = f"{ORG}/shifts/{_shift(c)}/episodes/1"
    with capture_sql() as statements:
        response = c.get(url)
        response.raise_for_status()
    e = response.json()
    tables = ("cycles", "quality_summaries", "planned_breaks")
    assert [sum(f"from {table}" in sql for sql in statements) for table in tables] == [1, 0, 0]
    assert e["window"] == {"start": "2026-11-01T08:33:30+05:00", "end": "2026-11-01T09:33:30+05:00"}
    ep = e["episode"]
    assert ep["start"].endswith("08:43:30+05:00") and ep["end"].endswith("09:23:30+05:00")
    assert (ep["cycles"], ep["produced"], ep["avg_duration_s"], ep["loss_seconds"], ep["loss_units"]) == (
        60,
        120,
        40,
        600,
        40,
    )
    assert (e["total"], e["prev"], e["next"]) == (4, None, 2)
    # время в таблице — завершение цикла: №88 закончился в 08:44:10
    assert e["cycles"][0]["no"] == 88 and e["cycles"][0]["end"].endswith("08:44:10+05:00") and len(e["cycles"]) == 60
    assert all(x["duration_s"] == 40 and x["produced"] == 2 for x in e["cycles"])
    assert e["window_cycles"][0]["end"] < ep["start"] and e["window_cycles"][-1]["end"] > ep["end"]
    assert e["context"]["active_cavities"] == 2 and e["context"]["product"] == "Корпус"


def test_episode_without_records_has_no_cause(as_user):
    c = as_user("sergey")
    sid = _shift(c)
    for i in (1, 2, 3, 4):
        e = c.get(f"{ORG}/shifts/{sid}/episodes/{i}").json()
        # 09:40 авария и 14:00 бункер лежат вне эпизодов и не подставляются как причина
        assert e["evidence"] == [], (i, e["evidence"])
    assert c.get(f"{ORG}/shifts/{sid}/episodes/5").status_code == 404


def test_analysis_batches_episode_evidence_and_matches_cards(as_user, capture_sql):
    from sqlalchemy import delete

    from app.db.models.investigations import MasterNote
    from app.db.models.shifts import ControllerMessage
    from app.db.session import session_factory

    client = as_user("sergey")
    sid = _shift(client)
    base = f"{ORG}/shifts/{sid}"
    episodes = client.get(f"{base}/episodes").json()["data"]
    assert len(episodes) == 4
    first, second = episodes[:2]
    message = ControllerMessage(
        shift_id=sid, record_id="episode-start", time=datetime.fromisoformat(first["start"]), message="Сигнал"
    )
    boundary = ControllerMessage(
        shift_id=sid, record_id="episode-end", time=datetime.fromisoformat(first["end"]), message="После эпизода"
    )
    note = MasterNote(
        shift_id=sid,
        record_id="episode-note",
        start=message.time,
        end=datetime.fromisoformat(second["end"]),
        comment="Осмотр",
    )
    old_note = MasterNote(
        shift_id=sid, record_id="moved-note", revision=1, start=note.start, end=note.end, comment="Осмотр"
    )
    moved_note = MasterNote(
        shift_id=sid,
        record_id="moved-note",
        revision=2,
        start=datetime.fromisoformat(episodes[2]["start"]),
        end=datetime.fromisoformat(episodes[2]["end"]),
        comment="Уточнено время",
    )
    with session_factory().begin() as db:
        db.add_all([message, boundary, note, old_note, moved_note])
    try:
        with capture_sql() as statements:
            response = client.get(f"{base}/analysis")
            response.raise_for_status()
        rows = response.json()["episodes"]
        for row in rows:
            card = client.get(f"{base}/episodes/{row['index']}").json()
            assert row["evidence_ids"] == [r["record_id"] for r in card["evidence"]]
        assert [key for key in rows[0]["evidence_ids"] if key.startswith("episode-")] == [
            "episode-start",
            "episode-note",
        ]
        assert [row["index"] for row in rows if "moved-note" in row["evidence_ids"]] == [3]
        assert "episode-note" in rows[1]["evidence_ids"]
        assert all("episode-note" not in row["evidence_ids"] for row in rows[2:])
        # Карточки остановок могут читать свои свидетельства через JOIN stop_events в этом же HTTP-запросе.
        episode_sql = [sql for sql in statements if "stop_events" not in sql]
        assert [sum(table in sql for sql in episode_sql) for table in ("controller_messages", "master_notes")] == [1, 1]
    finally:
        with session_factory().begin() as db:
            db.execute(delete(ControllerMessage).where(ControllerMessage.id.in_([message.id, boundary.id])))
            db.execute(delete(MasterNote).where(MasterNote.id.in_([note.id, old_note.id, moved_note.id])))


def test_observation_and_own_revision(as_user):
    op = as_user("dmitry")  # оператор TPA-01: может добавлять наблюдения
    sid = _shift(op)
    ep = op.get(f"{ORG}/shifts/{sid}/episodes/2").json()["episode"]
    r = op.post(
        f"{ORG}/notes",
        json={"shift_id": sid, "start": ep["start"], "end": ep["end"], "comment": "Форма горячая, цикл тянули вручную"},
    )
    assert r.status_code == 201, r.text
    note = r.json()
    e = op.get(f"{ORG}/shifts/{sid}/episodes/2").json()
    ev = e["evidence"][0]
    assert (
        ev["record_id"] == note["record_id"]
        and ev["origin"] == "user"
        and ev["author"] == "Дмитрий Соколов"
        and ev["editable"]
    )

    # чужую заметку менять нельзя, даже мастеру
    master = as_user("sergey")
    assert master.get(f"{ORG}/shifts/{sid}/episodes/2").json()["evidence"][0]["editable"] is False
    assert (
        master.post(
            f"{ORG}/notes/{note['note_id']}/revisions", json={"comment": "x", "expected_revision": 1}
        ).status_code
        == 403
    )

    # своя — только новой версией с проверкой версии
    narrower_start = (datetime.fromisoformat(ep["start"]) + timedelta(seconds=1)).isoformat()
    v2 = op.post(
        f"{ORG}/notes/{note['note_id']}/revisions",
        json={"comment": "Перегрев формы, цикл тянули вручную", "start": narrower_start, "expected_revision": 1},
    )
    assert v2.status_code == 201 and v2.json()["revision"] == 2
    stale = op.post(f"{ORG}/notes/{note['note_id']}/revisions", json={"comment": "ещё", "expected_revision": 1})
    assert stale.status_code == 409
    ev = op.get(f"{ORG}/shifts/{sid}/episodes/2").json()["evidence"]
    assert len(ev) == 1 and ev[0]["revision"] == 2 and ev[0]["text"].startswith("Перегрев")
    # Ссылка на первую запись стабильна. Правка текста с актуальной версией сохраняет уточнённый интервал.
    revised = op.post(
        f"{ORG}/notes/{note['note_id']}/revisions", json={"comment": "Замена датчика", "expected_revision": 2}
    )
    assert revised.status_code == 201 and revised.json()["revision"] == 3
    [current] = op.get(f"{ORG}/shifts/{sid}/episodes/2").json()["evidence"]
    assert (current["start"], current["end"]) == (narrower_start, ep["end"])


def test_note_rules_and_permissions(as_user):
    c = as_user("sergey")
    sid = _shift(c)
    bad = c.post(
        f"{ORG}/notes",
        json={
            "shift_id": sid,
            "start": "2026-11-01T17:00:00+05:00",
            "end": "2026-11-01T17:10:00+05:00",
            "comment": "вне смены",
        },
    )
    assert bad.status_code == 422
    assert bad.json()["error"]["details"]["field"] == "start"
    empty = c.post(
        f"{ORG}/notes",
        json={
            "shift_id": sid,
            "start": "2026-11-01T09:00:00+05:00",
            "end": "2026-11-01T09:10:00+05:00",
            "comment": "  ",
        },
    )
    assert empty.status_code == 422
    # руководитель читает, но наблюдения не добавляет; наблюдатель тоже
    for who in ("anna", "viewer"):
        u = as_user(who)
        assert u.get(f"{ORG}/shifts/{sid}/episodes/1").json()["permissions"]["notes_create"] is False
        r = u.post(
            f"{ORG}/notes",
            json={
                "shift_id": sid,
                "start": "2026-11-01T09:00:00+05:00",
                "end": "2026-11-01T09:10:00+05:00",
                "comment": "x",
            },
        )
        assert r.status_code == 403
    # оператор TPA-01 не пишет на чужой станок: смена TPA-02 для него не существует
    op = as_user("dmitry")
    s02 = _shift(as_user("anna"), "S02")
    assert (
        op.post(
            f"{ORG}/notes",
            json={
                "shift_id": s02,
                "start": "2026-11-01T09:00:00+05:00",
                "end": "2026-11-01T09:10:00+05:00",
                "comment": "x",
            },
        ).status_code
        == 404
    )


def test_note_on_stop_marks_ai_assessment_stale_but_keeps_decision(as_user, fake_model, assessment_worker):
    fake_model(
        lambda payload: {
            "status": "proposed",
            "category": "material_wait",
            "explanation": "Бункер пуст, гранулу подвезли поздно.",
            "evidence_ids": [r["record_id"] for r in payload["records"]],
            "conflict": False,
        }
    )
    c = as_user("sergey")
    sid = _shift(c)
    d2 = next(
        e
        for e in c.get(f"{ORG}/events", params={"source": "training-01", "shift": sid, "status": "all"}).json()["data"]
        if e["record_id"] == "S01-D2"
    )
    assert c.post(f"{ORG}/events/{d2['id']}/assessments").status_code == 202
    assert assessment_worker() == 1  # оценка выполнена исполнителем до новой заметки
    version = c.get(f"{ORG}/events/{d2['id']}").json()["version"]
    assert (
        c.put(
            f"{ORG}/events/{d2['id']}/decision", json={"category": "material_wait", "expected_version": version}
        ).status_code
        == 200
    )
    r = c.post(
        f"{ORG}/notes",
        json={
            "shift_id": sid,
            "start": "2026-11-01T14:05:00+05:00",
            "end": "2026-11-01T14:15:00+05:00",
            "comment": "Ждали погрузчик",
        },
    )
    assert r.status_code == 201
    e = c.get(f"{ORG}/events/{d2['id']}").json()
    assert e["assessment"]["stale"] is True  # свидетельства изменились после анализа
    assert (
        e["decision"]["category"] == "material_wait" and e["decision"]["revision"] == version + 1
    )  # вердикт не переписан
    assert any(x["origin"] == "user" for x in e["evidence"])
    a = c.get(f"{ORG}/shifts/{sid}/analysis").json()
    assert a["metrics"]["oee"] == pytest.approx(0.76) and a["metrics"]["stop_seconds"] == 3000


def test_cycle_pages_use_completion_time_and_cycle_number(as_user):
    client = as_user("dmitry")
    base = f"{ORG}/shifts/{_shift(client)}"
    cycles = client.get(base + "/analysis").json()["cycles"]
    url = base + "/cycles"
    # Два соседних окна делят граничный цикл ровно один раз; смена заканчивается включительно.
    params = {"start": cycles[85]["end"], "end": cycles[89]["end"], "limit": 2}
    first = client.get(url, params=params)
    first.raise_for_status()
    assert first.json() == {"data": cycles[86:88], "next_cursor": cycles[87]["no"]}
    second = client.get(url, params={**params, "cursor": first.json()["next_cursor"]})
    assert second.json() == {"data": cycles[88:90], "next_cursor": None}
    adjacent = client.get(url, params={"start": params["end"], "limit": 1})
    assert adjacent.json()["data"] == cycles[90:91]
    assert client.get(url, params={"cursor": cycles[-1]["no"]}).json() == {"data": [], "next_cursor": None}
    for invalid in (
        {"limit": 0},
        {"limit": 501},
        {"cursor": -1},
        {"start": "2026-11-01T08:00"},
        {"start": "0001-01-01T00:00:00+05:00"},
        {"start": params["end"], "end": params["start"]},
    ):
        assert client.get(url, params=invalid).status_code == 422


def test_episode_list_shares_method_and_preserves_whole_intervals(as_user, capture_sql):
    client = as_user("sergey")
    base = f"{ORG}/shifts/{_shift(client)}"
    detail = client.get(base + "/episodes/1").json()
    with capture_sql() as statements:
        listing = client.get(base + "/episodes")
        listing.raise_for_status()
    tables = ("cycles", "state_observations", "planned_breaks", "quality_summaries")
    assert {table: sum(f"from {table}" in sql for sql in statements) for table in tables} == {
        "cycles": 1,
        "state_observations": 0,
        "planned_breaks": 0,
        "quality_summaries": 0,
    }
    assert len(listing.json()["data"]) == 4
    assert listing.json()["method"] == detail["method"]
    assert listing.json()["data"][0] == detail["episode"]
    inside = {"start": "2026-11-01T08:50:00+05:00", "end": "2026-11-01T08:51:00+05:00"}
    assert client.get(base + "/episodes", params=inside).json()["data"] == [detail["episode"]]
    assert client.get(base + "/episodes", params={"end": detail["episode"]["start"]}).json()["data"] == []


def test_cycle_and_episode_lists_respect_machine_and_replay(as_user):
    master = as_user("sergey")
    operator = as_user("dmitry")
    other = _shift(master, "S02")
    own = _shift(master)
    other_company = as_user("bob")
    run = master.post(f"{ORG}/runs", json={"template_shift_id": own, "speed": 1}).json()
    for resource in ("cycles", "episodes"):
        assert operator.get(f"{ORG}/shifts/{other}/{resource}").status_code == 404
        assert other_company.get(f"/api/v1/organizations/org-b/shifts/{own}/{resource}").status_code == 404
        assert master.get(f"{ORG}/shifts/{run['replay_shift_id']}/{resource}").json()["data"] == []
