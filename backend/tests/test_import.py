"""Импорт: состав, повтор без удвоения, конфликт ключа (D01, D05–D07)."""

import asyncio
from pathlib import Path

import pytest
from sqlalchemy import func, select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.investigations import MasterNote, StopEvent
from app.db.models.shifts import ControllerMessage, Cycle, Shift, StateObservation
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
