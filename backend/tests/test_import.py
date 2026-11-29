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
