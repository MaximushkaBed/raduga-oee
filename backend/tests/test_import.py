"""Импорт: состав, повтор без удвоения, конфликт ключа (D01, D05–D07)."""

import asyncio
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.investigations import MasterNote
from app.db.models.shifts import ControllerMessage, Cycle, Shift, StateObservation, StopEvent
from app.db.models.sources import DataSource
from app.sources import ingestion

FIX = Path(__file__).resolve().parents[2] / "spec" / "data" / "participant"


def _ctx():
    s = dbmod.session_factory()()
    org = s.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
    src = s.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == "training-01"))
    return s, org, src


def _count(s, model, org):
    src = s.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == "training-01"))
    return s.scalar(
        select(func.count()).select_from(model).join(Shift, model.shift_id == Shift.id).where(Shift.source_id == src.id)
    )


def test_full_source_counts():
    s, org, src = _ctx()
    shifts = s.scalar(select(func.count()).select_from(Shift).where(Shift.source_id == src.id))
    assert shifts == 10
    assert _count(s, Cycle, org) == 8081
    assert s.scalar(select(func.sum(Cycle.produced)).join(Shift).where(Shift.source_id == src.id)) == 25064
    on_boundary = s.execute(
        select(Shift.external_id, Cycle.cycle_no).join(Cycle).where(Shift.source_id == src.id, Cycle.end == Shift.end)
    ).all()
    assert sorted(on_boundary) == [
        ("S01", 720),
        ("S02", 898),
        ("S03", 740),
        ("S04", 960),
        ("S05", 709),
        ("S06", 957),
        ("S07", 726),
        ("S08", 927),
        ("S09", 735),
        ("S10", 709),
    ]
    assert _count(s, StateObservation, org) == 70
    s01 = s.scalar(select(Shift).where(Shift.source_id == src.id, Shift.external_id == "S01"))
    assert s.scalar(select(func.count()).select_from(StopEvent).where(StopEvent.shift_id == s01.id)) == 2
    assert (
        s.scalar(select(func.count()).select_from(ControllerMessage).where(ControllerMessage.shift_id == s01.id)) == 2
    )
    assert (
        s.scalar(
            select(func.count())
            .select_from(MasterNote)
            .where(MasterNote.shift_id == s01.id, MasterNote.origin == "import")
        )
        == 2
    )
    s.close()


def test_reimport_same_files_adds_nothing():
    s, org, src = _ctx()
    before = _count(s, Cycle, org)
    files = [(p.name, p.read_bytes()) for p in (FIX / "basic" / "S01").glob("*.csv")]
    batch = ingestion.create_preview(s, org, src, files, None)
    assert batch.report["can_commit"] and batch.report["new_records"] == 0
    assert batch.report["counts"]["cycles"]["duplicate"] == 720
    ingestion.commit_batch(s, org, src, batch)
    assert _count(s, Cycle, org) == before
    s.close()


def test_same_key_other_payload_is_conflict():
    s, org, src = _ctx()
    data = (FIX / "basic" / "S01" / "quality.csv").read_bytes().replace(b"1440,72", b"1440,70")
    batch = ingestion.create_preview(s, org, src, [("quality.csv", data)], None)
    assert not batch.report["can_commit"]
    assert batch.report["counts"]["quality"]["conflict"] == 1
    assert any(e["code"] == "conflict_existing_key" for e in batch.report["errors"])
    s.close()


def test_errors_point_to_file_row_field():
    s, org, src = _ctx()
    bad = "﻿machine_id,shift_id,record_id,start,end,state\nTPA-01,S99,X,2026-11-09T08:00:00,2026-11-09T09:00:00+05:00,RUN\n"
    batch = ingestion.create_preview(s, org, src, [("states.csv", bad.encode("utf-8"))], None)
    assert {"filename": "states.csv", "row": 2, "field": "start", "code": "invalid_datetime"} in batch.report["errors"]
    s.close()


@pytest.mark.parametrize(("field", "value"), [("duration_s", "inf"), ("duration_s", "nan"), ("cycle_no", str(2**31))])
def test_preview_reports_unsupported_number(field, value):
    """Обе БД отклоняют непредставимый показатель с координатой строки уже на предпросмотре."""
    header, first_cycle = (FIX / "basic" / "S01" / "cycles.csv").read_text(encoding="utf-8-sig").splitlines()[:2]
    cells = first_cycle.split(",")
    cells[header.split(",").index(field)] = value
    payload = (header + "\n" + ",".join(cells)).encode()
    session, org, source = _ctx()
    with session:
        preview = ingestion.create_preview(session, org, source, [("cycles.csv", payload)], None)
        assert not preview.report["can_commit"]
        assert {"filename": "cycles.csv", "row": 2, "field": field, "code": "invalid_number"} in preview.report[
            "errors"
        ]


def test_http_preview_parses_csv_outside_the_event_loop(as_user, monkeypatch):
    """Синхронный парсер и SQLAlchemy не должны занимать поток цикла событий API."""
    original = ingestion.create_preview
    observed = []

    def checked_preview(*args, **kwargs):
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            observed.append("worker")
        else:
            observed.append("event_loop")
        return original(*args, **kwargs)

    monkeypatch.setattr(ingestion, "create_preview", checked_preview)
    file = FIX / "basic" / "S01" / "quality.csv"
    response = as_user("sergey").post(
        "/api/v1/organizations/raduga-demo/imports/preview",
        data={"source": "training-01"},
        files={"files": (file.name, file.read_bytes(), "text/csv")},
    )
    assert response.status_code == 200
    assert observed == ["worker"]


def _s01_as_new_shift(shift_id, filename, old, new):
    """Пакет S01 под новым номером смены с одной правкой в первой строке данных файла filename."""
    files = []
    for path in sorted((FIX / "basic" / "S01").glob("*.csv")):
        data = path.read_bytes().replace(b"S01", shift_id.encode())
        if path.name == filename:
            data = data.replace(old.encode(), new.encode(), 1)
        files.append(("files", (path.name, data, "text/csv")))
    return files


def test_cycle_outside_shift_identifies_csv_row(as_user):
    """Конец цикла в смене, но одна микросекунда его работы относится к предыдущей смене."""
    files = _s01_as_new_shift("WINDOW-CSV", "cycles.csv", "08:00:30+05:00,30,2", "08:00:30+05:00,30.000001,2")
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    response = client.post(f"{url}/preview", data={"source": "training-01"}, files=files)
    response.raise_for_status()
    batch = response.json()
    assert not batch["report"]["can_commit"]
    assert batch["report"]["errors"] == [
        {"filename": "cycles.csv", "row": 2, "field": "duration_s", "code": "outside_shift_window"}
    ]
    assert client.post(f"{url}/{batch['batch_id']}/commit").status_code == 409


# Смена S01: 08:00–16:00 +05:00, то есть 03:00–11:00 UTC. Окно полуоткрытое: start <= time < end.
@pytest.mark.parametrize(
    ("time", "inside"),
    [
        ("2026-11-01T08:00:00+05:00", True),
        ("2026-11-01T03:00:00+00:00", True),
        ("2026-11-01T02:59:59+00:00", False),
        ("2026-11-01T16:00:00+05:00", False),
        ("2026-11-01T11:00:00+00:00", False),
    ],
)
def test_controller_message_must_fall_into_new_shift_window(as_user, time, inside):
    """Время сообщения сравнивается с окном смены как момент, а не как запись с тем же смещением."""
    files = _s01_as_new_shift("WINDOW-MSG", "messages.csv", "2026-11-01T09:40:07+05:00", time)
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    response = client.post(f"{url}/preview", data={"source": "training-01"}, files=files)
    response.raise_for_status()
    batch = response.json()
    if inside:
        # Допустимую границу не фиксируем: БД общая на весь прогон тестов.
        assert batch["report"]["can_commit"] and batch["report"]["errors"] == []
        return
    assert not batch["report"]["can_commit"]
    assert batch["report"]["errors"] == [
        {"filename": "messages.csv", "row": 2, "field": "time", "code": "outside_shift_window"}
    ]
    assert client.post(f"{url}/{batch['batch_id']}/commit").status_code == 409


# Начало и конец записи могут совпадать с границами смены. Нулевые и обратные интервалы отклоняет парсер.
@pytest.mark.parametrize("filename", ["notes.csv", "planned_breaks.csv", "states.csv"])
@pytest.mark.parametrize(
    ("field", "value", "inside"),
    [
        ("start", "2026-11-01T03:00:00+00:00", True),
        ("start", "2026-11-01T02:59:59+00:00", False),
        ("end", "2026-11-01T14:00:00+03:00", True),
        ("end", "2026-11-01T14:00:01+03:00", False),
    ],
)
def test_interval_must_fit_new_shift_window(as_user, filename, field, value, inside):
    """Начало правится в первой строке файла, конец — в последней: так состояния не налезают друг на друга."""
    lines = (FIX / "basic" / "S01" / filename).read_text(encoding="utf-8-sig").splitlines()
    at = lines[0].split(",").index("start")
    row = 2 if field == "start" else len(lines)
    old = lines[row - 1].split(",")[at : at + 2]
    new = [value, old[1]] if field == "start" else [old[0], value]
    files = _s01_as_new_shift("WINDOW-INTERVAL", filename, ",".join(old), ",".join(new))
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    response = client.post(f"{url}/preview", data={"source": "training-01"}, files=files)
    response.raise_for_status()
    batch = response.json()
    if inside:
        assert batch["report"]["can_commit"] and batch["report"]["errors"] == []
        return
    assert not batch["report"]["can_commit"]
    assert batch["report"]["errors"] == [
        {"filename": filename, "row": row, "field": field, "code": "outside_shift_window"}
    ]
    assert client.post(f"{url}/{batch['batch_id']}/commit").status_code == 409


@pytest.mark.parametrize(
    ("filename", "original", "value", "field", "code"),
    [
        ("messages.csv", "TYPED-FIELDS-A0", "X" * 65, "record_id", "value_too_long"),
        ("shifts.csv", "Корпус", "К" * 129, "product", "value_too_long"),
    ],
)
def test_csv_value_fits_storage_before_acceptance(as_user, filename, original, value, field, code):
    files = _s01_as_new_shift("TYPED-FIELDS", filename, original, value)
    # Идентификаторы источника также содержат «S01», поэтому при переименовании меняется и record_id.
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    response = client.post(f"{url}/preview", data={"source": "training-01"}, files=files)
    response.raise_for_status()
    preview = response.json()
    assert {"filename": filename, "row": 2, "field": field, "code": code} in preview["report"]["errors"]
    assert not preview["report"]["can_commit"]
    assert client.post(f"{url}/{preview['batch_id']}/commit").status_code == 409


def test_csv_identifies_duplicate_cycle_number_before_commit(as_user):
    filename = "cycles.csv"
    original = (FIX / "basic" / "S01" / filename).read_text(encoding="utf-8-sig").splitlines()[1]
    first = original.replace("S01", "TYPED-KEYS")
    files = _s01_as_new_shift("TYPED-KEYS", filename, first, first + "\n" + first.replace(",1,", ",01,", 1))
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    preview = client.post(f"{url}/preview", data={"source": "training-01"}, files=files).json()
    assert {"filename": filename, "row": 3, "field": None, "code": "conflict_in_batch"} in preview["report"]["errors"]
    assert not preview["report"]["can_commit"]
    assert client.post(f"{url}/{preview['batch_id']}/commit").status_code == 409


def test_csv_cannot_mix_with_live_events(as_user):
    client = as_user("sergey")
    url = "/api/v1/organizations/raduga-demo/imports"
    path = FIX / "basic" / "S01" / "quality.csv"
    response = client.post(
        f"{url}/preview", data={"source": "stream-01"}, files={"files": (path.name, path.read_bytes())}
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "source_not_import"


def test_whole_shift_without_cycles_keeps_a_known_zero(as_user):
    client = as_user("bob")
    org_url = "/api/v1/organizations/org-b"
    shift = "ZERO-D13"
    with dbmod.session_factory()() as session:
        org = session.scalar(select(Organization).where(Organization.slug == "org-b"))
        session.add(
            DataSource(organization_id=org.id, slug="zero-output-test", kind="import", title="Смена без выпуска")
        )
        session.commit()

    files = {
        "shifts": "machine_id,shift_id,product,start,end,planned_seconds,ideal_cycle_s,active_cavities,target_good\n"
        f"TPA-01,{shift},Корпус,2026-11-10T03:00:00Z,2026-11-10T04:00:00Z,3600,30,2,120\n",
        "states": "machine_id,shift_id,record_id,start,end,state\n"
        f"TPA-01,{shift},S0,2026-11-10T03:00:00Z,2026-11-10T04:00:00Z,STOP\n",
        "quality": f"machine_id,shift_id,scope,produced,rejected\nTPA-01,{shift},whole_shift,0,0\n",
        "cycles": "machine_id,shift_id,cycle_no,end,duration_s,produced\n",
    }

    def preview(payload):
        response = client.post(
            f"{org_url}/imports/preview",
            data={"source": "zero-output-test"},
            files=[("files", (f"{name}.csv", contents, "text/csv")) for name, contents in payload.items()],
        )
        response.raise_for_status()
        return response.json()

    for partial in (
        {key: value for key, value in files.items() if key != "cycles"},
        {**files, "quality": files["quality"].replace("whole_shift", "observed_cycles_only")},
        {**files, "quality": files["quality"].replace("whole_shift,0,0", "whole_shift,2,0")},
    ):
        refused = preview(partial)
        assert any(error["code"] == "missing_cycles" for error in refused["report"]["errors"])
        assert client.post(f"{org_url}/imports/{refused['batch_id']}/commit").status_code == 409

    accepted = preview(files)
    assert accepted["report"]["can_commit"]
    client.post(f"{org_url}/imports/{accepted['batch_id']}/commit").raise_for_status()
    shift_id = client.get(f"{org_url}/shifts", params={"source": "zero-output-test"}).json()["data"][0]["id"]
    metrics = client.get(f"{org_url}/shifts/{shift_id}/analysis").json()["metrics"]
    assert metrics["complete"] and metrics["good"] == metrics["oee"] == metrics["run_seconds"] == 0
    assert metrics["performance"] is None and metrics["quality"] is None


def test_source_record_pages_preserve_file_order_and_scope(as_user):
    """Строка с тем же номером из второго CSV остаётся доступной на следующей странице."""
    url = "/api/v1/organizations/raduga-demo/sources/training-01/records"
    master = as_user("sergey")
    params = {"schema": "messages"}
    expected = master.get(url, params=params).json()["data"]
    assert len(expected) == 20 and expected[0]["row"] == expected[1]["row"]
    page = master.get(url, params={**params, "limit": 1}).json()
    assert page["data"] == expected[:1]
    tail = master.get(url, params={**params, "cursor": page["next_cursor"], "limit": 19}).json()
    assert tail == {"data": expected[1:], "next_cursor": None}

    batch = expected[0]["batch_id"]
    in_batch = master.get(url, params={**params, "batch_id": batch}).json()["data"]
    assert in_batch == [item for item in expected if item["batch_id"] == batch]
    foreign = master.get(url, params={**params, "shift": "S02", "limit": 1}).json()["next_cursor"]
    operator = as_user("dmitry")
    assert foreign and operator.get(url, params={**params, "cursor": foreign}).status_code == 404
    assert master.get(url, params={**params, "limit": 5001}).status_code == 422
