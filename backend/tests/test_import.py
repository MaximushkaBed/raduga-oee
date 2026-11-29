"""Импорт: состав, повтор без удвоения, конфликт ключа (D01, D05–D07)."""

from pathlib import Path

from sqlalchemy import func, select

from app import db as dbmod
from app import ingestion
from app import models as m

FIX = Path(__file__).resolve().parents[1] / "fixtures" / "participant"


def _ctx():
    s = dbmod.session_factory()()
    org = s.scalar(select(m.Organization).where(m.Organization.slug == "raduga-demo"))
    src = s.scalar(
        select(m.DataSource).where(m.DataSource.organization_id == org.id, m.DataSource.slug == "training-01")
    )
    return s, org, src


def _count(s, model, org):
    src = s.scalar(
        select(m.DataSource).where(m.DataSource.organization_id == org.id, m.DataSource.slug == "training-01")
    )
    return s.scalar(
        select(func.count())
        .select_from(model)
        .join(m.Shift, model.shift_id == m.Shift.id)
        .where(m.Shift.source_id == src.id)
    )


def test_full_source_counts():
    s, org, src = _ctx()
    shifts = s.scalar(select(func.count()).select_from(m.Shift).where(m.Shift.source_id == src.id))
    assert shifts == 10
    assert _count(s, m.Cycle, org) == 8081
    assert _count(s, m.StateObservation, org) == 70
    s01 = s.scalar(select(m.Shift).where(m.Shift.source_id == src.id, m.Shift.external_id == "S01"))
    assert s.scalar(select(func.count()).select_from(m.StopEvent).where(m.StopEvent.shift_id == s01.id)) == 2
    assert (
        s.scalar(select(func.count()).select_from(m.ControllerMessage).where(m.ControllerMessage.shift_id == s01.id))
        == 2
    )
    assert (
        s.scalar(
            select(func.count())
            .select_from(m.MasterNote)
            .where(m.MasterNote.shift_id == s01.id, m.MasterNote.origin == "import")
        )
        == 2
    )
    s.close()


def test_reimport_same_files_adds_nothing():
    s, org, src = _ctx()
    before = _count(s, m.Cycle, org)
    files = [(p.name, p.read_bytes()) for p in (FIX / "basic" / "S01").glob("*.csv")]
    batch = ingestion.create_preview(s, org, src, files, None)
    assert batch.report["can_commit"] and batch.report["new_records"] == 0
    assert batch.report["counts"]["cycles"]["duplicate"] == 720
    ingestion.commit_batch(s, org, src, batch)
    assert _count(s, m.Cycle, org) == before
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
