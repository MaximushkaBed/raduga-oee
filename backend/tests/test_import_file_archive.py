"""Исходные выгрузки проходят путь от HTTP-предпросмотра до commit без перекодирования."""

import codecs
import hashlib
from pathlib import Path

import pytest
from sqlalchemy import select

from app.db import session as db
from app.db.models.sources import ImportBatch, SourceFile

IMPORTS = "/api/v1/organizations/raduga-demo/imports"
FIXTURE = Path(__file__).resolve().parents[2] / "spec/data/participant/basic/S01"


def preview(client, files):
    response = client.post(
        f"{IMPORTS}/preview",
        data={"source": "training-01"},
        files=[("files", (name, content, "text/csv")) for name, content in files],
    )
    response.raise_for_status()
    return response.json()


def archive(session, batch_id):
    return session.scalars(
        select(SourceFile).where(SourceFile.batch_id == batch_id).order_by(SourceFile.position)
    ).all()


def test_preview_and_commit_use_original_bytes(as_user):
    client = as_user("sergey")
    files = [(p.name, p.read_bytes()) for p in sorted(FIXTURE.glob("*.csv"))]
    # Один файл приходит без BOM и с LF, остальные сохраняют исходный BOM и CRLF.
    name, content = files[0]
    files[0] = (name, content.removeprefix(codecs.BOM_UTF8).replace(b"\r\n", b"\n"))
    result = preview(client, files)
    assert result["report"]["can_commit"]
    with db.session_factory()() as session:
        stored = archive(session, result["batch_id"])
        assert {f.filename: f.content_bytes for f in stored} == dict(files)
    expected = {name: (len(data), hashlib.sha256(data).hexdigest()) for name, data in files}
    commit_url = f"{IMPORTS}/{result['batch_id']}/commit"
    for replayed in [False, True]:
        response = client.post(commit_url)
        response.raise_for_status()
        receipt = response.json()
        assert receipt["replayed"] is replayed
        for report in (result["report"], receipt["report"]):
            assert {f["filename"]: (f["size_bytes"], f["sha256"]) for f in report["files"]} == expected
            assert report["new_records"] == 0


def test_invalid_attachment_cannot_disappear_on_commit(as_user):
    client = as_user("sergey")
    files = [(p.name, p.read_bytes()) for p in sorted(FIXTURE.glob("*.csv"))]
    # Одинаковые имена разрешены multipart. Каждое вложение имеет свои байты.
    files += [
        ("quality.csv", b"\xffprivate-marker"),
        ("quality.csv", b""),
        ("unknown.csv", b"unknown_header\n"),
        ("nul.csv", b"\x00"),
    ]
    result = preview(client, files)
    assert [(item["filename"], item["size_bytes"]) for item in result["report"]["files"]] == [
        (name, len(data)) for name, data in files
    ]
    assert not result["report"]["can_commit"]
    assert "private-marker" not in str(result["report"])
    with db.session_factory()() as session:
        assert [(f.filename, f.content_bytes) for f in archive(session, result["batch_id"])] == files
    response = client.post(f"{IMPORTS}/{result['batch_id']}/commit")
    assert response.status_code == 409
    assert "private-marker" not in response.text
    with db.session_factory()() as session:
        assert session.get(ImportBatch, result["batch_id"]).status == "preview"


@pytest.mark.parametrize("change", ["content", "missing_file", "unavailable"])
def test_damaged_archive_cannot_be_committed(as_user, change):
    client = as_user("sergey")
    result = preview(client, [(p.name, p.read_bytes()) for p in sorted(FIXTURE.glob("*.csv"))])
    assert result["report"]["can_commit"]
    with db.session_factory()() as session:
        file = archive(session, result["batch_id"])[0]
        if change == "content":
            # CSV по-прежнему разбирается. Расхождение видно по исходным байтам.
            file.content_bytes += b"\r\n"
        elif change == "unavailable":
            file.legacy_text = file.content_bytes.decode("utf-8-sig")
            file.content_bytes = None
        else:
            session.delete(file)
        session.commit()
    set_historical_version(result["batch_id"], None)
    response = client.post(f"{IMPORTS}/{result['batch_id']}/commit")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "import_rejected"
    with db.session_factory()() as session:
        assert session.get(ImportBatch, result["batch_id"]).status == "preview"


def set_historical_version(batch_id, version):
    with db.session_factory()() as session:
        batch = session.get(ImportBatch, batch_id)
        report = dict(batch.report)
        if version is None:
            report.pop("parser_version", None)
        else:
            report["parser_version"] = version
        batch.report = report
        session.commit()
        return report


@pytest.mark.parametrize("saved_version", [None, "previous-rules"])
def test_commit_requires_preview_under_current_rules(as_user, saved_version):
    """Старый предпросмотр остаётся доступным, повторная загрузка создаёт пригодный к принятию пакет."""
    client = as_user("sergey")
    files = [(p.name, p.read_bytes()) for p in sorted(FIXTURE.glob("*.csv"))]
    original = preview(client, files)
    old_report = set_historical_version(original["batch_id"], saved_version)

    refused = client.post(f"{IMPORTS}/{original['batch_id']}/commit")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "import_preview_outdated"
    with db.session_factory()() as session:
        batch = session.get(ImportBatch, original["batch_id"])
        assert batch.status == "preview" and batch.committed_at is None
        assert batch.report == old_report

    fresh = preview(client, files)
    assert fresh["batch_id"] != original["batch_id"]
    accepted = client.post(f"{IMPORTS}/{fresh['batch_id']}/commit")
    accepted.raise_for_status()
    version = fresh["report"]["parser_version"]
    assert isinstance(version, str) and version
    assert accepted.json()["report"]["parser_version"] == version


@pytest.mark.parametrize("saved_version", [None, "previous-rules"])
def test_committed_batch_replays_historical_report(as_user, saved_version):
    """Квитанция уже принятой поставки выдаётся в исходном виде, в том числе до введения версий."""
    client = as_user("sergey")
    package = preview(client, [("quality.csv", (FIXTURE / "quality.csv").read_bytes())])
    url = f"{IMPORTS}/{package['batch_id']}/commit"
    client.post(url).raise_for_status()
    report = set_historical_version(package["batch_id"], saved_version)
    replay = client.post(url)
    replay.raise_for_status()
    assert replay.json()["replayed"] and replay.json()["report"] == report
