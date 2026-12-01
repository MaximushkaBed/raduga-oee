"""Фоновый разбор уже принятых CSV: настоящий исполнитель, отдельная PostgreSQL, модель за портом."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from conftest import PASSWORD, _migrate
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker
from test_live_ingestion import STREAM, event, start

from app.db import session as dbmod
from app.db.models.investigations import CauseAssessment, MasterNote
from app.db.models.shifts import StopEvent
from app.db.models.sources import DataSource
from app.demo.seed import FIXTURES, seed_demo
from app.investigations import assessments, worker
from app.sources import ingestion

EVENTS = "/api/v1/organizations/raduga-demo/events"


@pytest.fixture
def archive(migration_engine, monkeypatch):
    """У исполнителя собственный архив, поэтому его проход не изменит оценки остальных тестов."""
    monkeypatch.setattr(dbmod, "_SessionLocal", sessionmaker(bind=migration_engine, expire_on_commit=False))
    monkeypatch.setenv("AI_PROVIDER", "openai")
    monkeypatch.setenv("OPENAI_API_KEY", "test-local-only")
    monkeypatch.setenv("IMPORT_AUTO_ASSESS", "true")
    _migrate()
    return seed_demo(PASSWORD)


def _import_s01(org, slug="training-01", *, without_messages=False):
    files = [
        (path.name, path.read_bytes())
        for path in sorted((FIXTURES / "basic" / "S01").glob("*.csv"))
        if not without_messages or path.name != "messages.csv"
    ]
    with dbmod.session_factory()() as db:
        source = db.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == slug))
        if source is None:
            source = DataSource(organization_id=org.id, slug=slug, title=slug, kind="import")
            db.add(source)
            db.flush()
        preview = ingestion.create_preview(db, org, source, files, None)
        assert preview.report["can_commit"], preview.report["errors"]
        return ingestion.commit_batch(db, org, source, preview)


def _proposal(payload):
    ids = sorted(record["record_id"] for record in payload["records"])
    return {
        "status": "proposed",
        "category": "failure" if "S01-A0" in ids else "material_wait",
        "explanation": "Причина следует из сообщения и заметки.",
        "evidence_ids": ids,
        "conflict": False,
    }


def test_worker_assesses_archived_s01_before_first_visit(archive, as_user, fake_model, monkeypatch):
    _import_s01(archive)
    model = fake_model(_proposal)
    # Старые файлы могли попасть в базу до появления ключа или при выключенном авторазборе.
    with monkeypatch.context() as m:
        m.delenv("OPENAI_API_KEY")
        assert worker.run_pending() == 0
    with monkeypatch.context() as m:
        m.setenv("IMPORT_AUTO_ASSESS", "false")
        assert worker.run_pending() == 0
    model.generate.assert_not_called()

    assert worker.run_pending() == 2
    client = as_user("sergey")
    response = client.get(EVENTS, params={"source": "training-01", "status": "all"})
    response.raise_for_status()
    stops = response.json()["data"]
    assert len(stops) == 2
    assert all(stop["assessment"]["status"] == "proposed" and stop["decision"] is None for stop in stops)
    assert {row["assessment"]["category"]: row["assessment"]["evidence_ids"] for row in stops} == {
        "failure": ["S01-A0", "S01-N0"],
        "material_wait": ["S01-A2", "S01-N2"],
    }
    assert _import_s01(archive)["new_records"] == 0
    assert worker.run_pending() == 0
    assert model.generate.call_count == 2
    with dbmod.session_factory()() as db:
        assert db.scalars(select(CauseAssessment.created_by)).all() == [None, None]


def test_backfill_skips_stops_without_current_evidence_before_limit(archive):
    """Устаревшая заметка в первом STOP не мешает разбору следующего при размере пачки один."""
    _import_s01(archive, "factory-archive", without_messages=True)
    with dbmod.session_factory().begin() as db:
        first, second = db.scalars(select(StopEvent).order_by(StopEvent.start)).all()
        db.add(
            MasterNote(
                shift_id=first.shift_id,
                record_id="S01-N0",
                revision=2,
                start=first.end,
                end=first.end + timedelta(minutes=1),
                comment="Уточнено время записи.",
            )
        )
    assert assessments.enqueue_import_assessments(limit=1) == 1
    assert assessments.enqueue_import_assessments(limit=1) == 0
    with dbmod.session_factory()() as db:
        result = db.scalars(select(CauseAssessment)).one()
        assert result.event_id == second.id and result.input_record_ids == ["S01-N2"]


def test_backfill_skips_busy_stop_and_keeps_manual_decision(archive, as_user):
    _import_s01(archive)
    with ThreadPoolExecutor(max_workers=1) as executor:
        with dbmod.session_factory().begin() as db:
            first, second = db.scalars(select(StopEvent).order_by(StopEvent.start)).all()
            db.execute(select(StopEvent.id).where(StopEvent.id == first.id).with_for_update())
            assert executor.submit(assessments.enqueue_import_assessments, limit=1).result(timeout=10) == 1
            assert db.scalars(select(CauseAssessment.event_id)).all() == [second.id]
    client = as_user("sergey")
    path = f"{EVENTS}/{first.id}"
    saved = client.put(path + "/decision", json={"category": "failure", "expected_version": 0})
    saved.raise_for_status()
    assert assessments.enqueue_import_assessments(limit=1) == 0
    card = client.get(path).json()
    assert card["decision"]["id"] == saved.json()["decision"]["id"]
    assert card["assessment_history"] == []


def test_archive_worker_respects_separate_stream_permissions(archive, as_user):
    """Технический отправитель вправе принять телеметрию, но не заказывать разбор потока."""
    shift = "source-scope"
    packets = [
        start(shift),
        event(shift, "state_change", record_id="stop", start="2026-11-10T08:00:00+05:00", state="STOP"),
        event(shift, "message", record_id="alarm", time="2026-11-10T08:03:00+05:00", message="Защита насоса"),
        event(shift, "state_change", record_id="restart", start="2026-11-10T08:10:00+05:00", state="RUN"),
    ]
    as_user("alexey").post(STREAM, json={"events": packets}).raise_for_status()
    with dbmod.session_factory()() as db:
        assert db.scalars(select(StopEvent.id)).one()
    assert assessments.enqueue_import_assessments() == 0
