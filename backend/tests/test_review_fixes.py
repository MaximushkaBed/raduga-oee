"""Регрессии по итогам архитектурного ревью (specs/backend/architecture.md)."""

import importlib
from datetime import timedelta
from pathlib import Path

from sqlalchemy import make_url, select

from app.core import config
from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.investigations import CauseAssessment
from app.db.models.sources import DataSource, ImportBatch
from app.db.types import utcnow
from app.sources import ingestion

ORG = "/api/v1/organizations/raduga-demo"
FIX = Path(__file__).resolve().parents[2] / "spec" / "data" / "participant"


def _ctx():
    s = dbmod.session_factory()()
    org = s.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
    src = s.scalar(select(DataSource).where(DataSource.organization_id == org.id, DataSource.slug == "training-01"))
    return s, org, src


def test_rows_for_already_imported_shift_are_rejected():
    """Находка 1: лишний STOP в принятую S01 раньше раздувал простой до 4800 с при плане 27000."""
    s, org, src = _ctx()
    extra = "﻿machine_id,shift_id,record_id,start,end,state\nTPA-01,S01,S01-X9,2026-11-01T08:10:00+05:00,2026-11-01T08:40:00+05:00,STOP\n"
    batch = ingestion.create_preview(s, org, src, [("states.csv", extra.encode("utf-8"))], None)
    assert not batch.report["can_commit"]
    assert {"filename": "states.csv", "row": 2, "field": "shift_id", "code": "shift_already_imported"} in batch.report[
        "errors"
    ]
    # полный повтор исходных файлов по-прежнему проходит как дубликаты
    files = [(p.name, p.read_bytes()) for p in (FIX / "basic" / "S01").glob("*.csv")]
    again = ingestion.create_preview(s, org, src, files, None)
    assert again.report["can_commit"] and again.report["new_records"] == 0
    s.close()


def test_admin_cannot_grant_themselves_a_production_role(as_user):
    """Находка 2: администратор выдавал себе «Наблюдателя» и читал смены (обход R05)."""
    admin = as_user("alexey")
    me = next(x for x in admin.get(f"{ORG}/members").json()["members"] if x["user"]["username"] == "alexey")
    r = admin.put(
        f"{ORG}/members/{me['id']}/assignments",
        json={
            "assignments": [*me["assignments"], {"role": "viewer", "scope_type": "organization", "scope_ids": []}],
            "expected_revision": me["revision"],
        },
    )
    assert r.status_code == 403
    assert admin.get(f"{ORG}/shifts", params={"source": "training-01"}).status_code == 403


def test_empty_values_in_env_fall_back_to_defaults(monkeypatch):
    """Находка 9: строка DATABASE_URL= из .env.example ломала первый запуск.

    Пустой адрес не считается адресом: берётся PostgreSQL из переменных Compose, пароль не искажается.
    """
    monkeypatch.setenv("DATABASE_URL", "")
    monkeypatch.setenv("AI_EFFORT", "")
    compose = {"PGHOST": "db", "PGPORT": "5432", "PGUSER": "raduga", "PGPASSWORD": "p@ss:w/rd", "PGDATABASE": "oee"}
    for key, value in compose.items():
        monkeypatch.setenv(key, value)
    s = importlib.reload(config).get_settings()
    url = make_url(s.database_url)
    assert (url.get_backend_name(), url.host, url.port, url.username, url.password, url.database) == (
        "postgresql",
        "db",
        5432,
        "raduga",
        "p@ss:w/rd",
        "oee",
    )
    assert s.ai_effort == "low"


def test_exhausted_assessment_is_interrupted_and_can_be_retried(as_user, assessment_worker):
    """Находка 3: анализ, потерянный при перезапуске, висел в running навсегда."""
    c = as_user("sergey")
    s01 = next(
        x for x in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if x["external_id"] == "S01"
    )
    ev = c.get(f"{ORG}/events", params={"source": "training-01", "shift": s01["id"], "status": "all"}).json()["data"][0]
    s = dbmod.session_factory()()
    from app.investigations.assessments import MAX_ATTEMPTS

    s.add(
        CauseAssessment(
            event_id=ev["id"],
            status="running",
            provider="test",
            model="x",
            prompt_version="v",
            input_hash="h",
            input_snapshot={"stop": {}, "records": []},
            attempts=MAX_ATTEMPTS,
            lease_until=utcnow() - timedelta(minutes=1),
            created_at=utcnow() - timedelta(minutes=30),
        )
    )
    s.commit()
    s.close()
    r = c.post(f"{ORG}/events/{ev['id']}/assessments")
    assert r.status_code == 202 and r.json()["status"] == "running"
    assert assessment_worker() == 1
    hist = c.get(f"{ORG}/events/{ev['id']}").json()["assessment_history"]
    assert any(h["error"] and h["error"]["code"] == "interrupted" for h in hist)
    assert hist[-1]["status"] != "running"  # новый анализ выполнен (в тестах модель отключена — честная ошибка)


def test_new_evidence_after_decision_returns_event_for_review(as_user):
    """Находка 5 / A10: решение без ИИ + новая заметка → событие снова требует внимания мастера."""
    c = as_user("anna")
    s02 = next(
        x for x in c.get(f"{ORG}/shifts", params={"source": "training-01"}).json()["data"] if x["external_id"] == "S04"
    )
    master = as_user("sergey")
    ev = master.get(f"{ORG}/events", params={"source": "training-01", "shift": s02["id"], "status": "all"}).json()[
        "data"
    ][0]
    v = master.get(f"{ORG}/events/{ev['id']}").json()["version"]
    assert (
        master.put(f"{ORG}/events/{ev['id']}/decision", json={"category": "other", "expected_version": v}).status_code
        == 200
    )
    assert master.get(f"{ORG}/events/{ev['id']}").json()["review_status"] == "confirmed"
    r = master.post(
        f"{ORG}/notes",
        json={"shift_id": s02["id"], "start": ev["start"], "end": ev["end"], "comment": "Уточнение после разбора"},
    )
    assert r.status_code == 201, r.text
    e = master.get(f"{ORG}/events/{ev['id']}").json()
    assert e["review_status"] == "needs_review" and e["decision"]["category"] == "other"  # вердикт не переписан
    queue = master.get(
        f"{ORG}/events", params={"source": "training-01", "shift": s02["id"], "status": "pending"}
    ).json()["data"]
    assert ev["id"] in {x["id"] for x in queue}


def test_raw_records_filtered_before_limit(as_user):
    """Находка 7: выборка обрезалась до фильтра по смене — циклы S10 не находились."""
    c = as_user("anna")
    rows = c.get(f"{ORG}/sources/training-01/records", params={"schema": "cycles", "shift": "S10"}).json()["data"]
    assert rows and all(r["payload"]["shift_id"] == "S10" for r in rows)


def test_preview_report_in_db_does_not_contain_file_text():
    """Отчёт проверки хранится без текста CSV: содержимое строк — только в SourceFile и только при праве raw read."""
    s, org, src = _ctx()
    files = [(p.name, p.read_bytes()) for p in (FIX / "basic" / "S01").glob("*.csv")]
    batch = ingestion.create_preview(s, org, src, files, None)
    batch_id = s.scalar(select(ImportBatch.id).where(ImportBatch.id == batch.id))
    s.close()
    fresh = dbmod.session_factory()()
    stored = fresh.get(ImportBatch, batch_id).report
    fresh.close()
    assert stored["files"] and all("_text" not in f for f in stored["files"])
