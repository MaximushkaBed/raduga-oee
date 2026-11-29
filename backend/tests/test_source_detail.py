"""Карточка источника: сверка архива, производственной полноты и области просмотра."""

import csv
import io
from pathlib import Path

import pytest
from sqlalchemy import select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.sources import DataSource, ImportBatch

URL = "/api/v1/organizations/raduga-demo/sources/training-01"
DATA = Path(__file__).resolve().parents[2] / "spec/data/participant"


@pytest.mark.parametrize("user,machines,shifts", [("anna", 2, 10), ("dmitry", 1, 5)])
def test_archive_and_signal_warning_follow_machine_scope(as_user, user, machines, shifts):
    client = as_user(user)
    response = client.get(URL)
    response.raise_for_status()
    detail = response.json()
    counts = {}
    for path in DATA.rglob("*.csv"):
        with path.open(encoding="utf-8-sig", newline="") as file:
            visible = sum(machines == 2 or row["machine_id"] == "TPA-01" for row in csv.DictReader(file))
        counts[path.stem] = counts.get(path.stem, 0) + visible
    assert detail["records_by_schema"] == counts
    assert {f["schema_type"] for f in detail["files"]} == counts.keys()
    assert len(detail["files"]) >= 14
    activity = detail["production"]
    assert (activity["machine_count"], activity["shift_count"]) == (machines, shifts)
    if machines == 1:
        assert activity["signal_warnings"] == []
    else:
        (warning,) = activity["signal_warnings"]
        assert (warning["shift"], warning["machine"], warning["no_signal_seconds"]) == ("S10", "TPA-02", 6000)
        assert warning["coverage"] == pytest.approx(7 / 9)
        assert warning["quality_scope"] == "observed_cycles_only"
        assert [(r["start"][11:16], r["end"][11:16]) for r in warning["intervals"]] == [("12:08", "13:48")]
        assert client.get(URL.split("/sources/")[0] + "/shifts/" + warning["shift_id"] + "/analysis").is_success


def test_admin_reads_archive_status_without_production_or_raw_data(as_user):
    client = as_user("alexey")
    response = client.get(URL)
    response.raise_for_status()
    detail = response.json()
    assert len(detail["files"]) >= 14 and all(f["status"] == "committed" for f in detail["files"])
    assert all(f["readable_records"] is None for f in detail["files"])
    assert detail["production"] is None and detail["records_by_schema"] is None
    assert client.get(URL + "-missing").status_code == 404


def test_repeat_archive_keeps_visible_files_without_doubling_counts(as_user):
    owner, operator = as_user("sergey"), as_user("dmitry")
    before = owner.get(URL).json()
    base = URL.split("/sources/")[0]
    files = [
        ("files", ("повтор-" + p.name, p.read_bytes(), "text/csv")) for p in sorted((DATA / "basic/S01").glob("*.csv"))
    ]
    preview = owner.post(base + "/imports/preview", data={"source": "training-01"}, files=files)
    preview.raise_for_status()
    batch = preview.json()["batch_id"]
    assert owner.get(URL).json() == before
    result = owner.post(f"{base}/imports/{batch}/commit")
    result.raise_for_status()
    assert result.json()["report"]["new_records"] == 0
    after = owner.get(URL).json()
    assert after["records_by_schema"] == before["records_by_schema"]
    repeated = [f for f in after["files"] if f["batch_id"] == batch]
    assert {f["schema_type"]: f["filename"] for f in repeated} == {
        p.stem: "повтор-" + p.name for p in (DATA / "basic/S01").glob("*.csv")
    }
    assert all(f["readable_records"] == 0 for f in repeated)
    assert after["duplicate_records"] == before["duplicate_records"] + 734
    assert sum(f["batch_id"] == batch for f in operator.get(URL).json()["files"]) == 7
    batches = next(
        src["batches"] for src in operator.get(base + "/sources").json()["data"] if src["slug"] == "training-01"
    )
    assert next(b for b in batches if b["id"] == batch)["new_records"] == 0
    assert sum(b["new_records"] for b in batches if b["status"] == "committed") == sum(
        operator.get(URL).json()["records_by_schema"].values()
    )
    old = next(f for f in before["files"] if f["schema_type"] == "messages" and f["readable_records"])
    params = {"batch_id": old["batch_id"], "schema": "messages", "filename": old["filename"]}
    assert len(owner.get(URL + "/records", params=params).json()["data"]) == old["readable_records"]
    assert owner.get(URL + "/records", params={**params, "filename": "другой.csv"}).json()["data"] == []


def test_mixed_batch_hides_other_machine_files_and_supports_legacy_reports(as_user):
    """Внутри одного пакета две смены и отдельные имена файлов для каждого станка."""
    slug = "mixed-file-scope"
    with dbmod.session_factory().begin() as db:
        org = db.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        db.add(DataSource(organization_id=org.id, slug=slug, kind="import", title="Проверка файлов"))

    files = []
    for p in sorted((DATA / "basic/S01").glob("*.csv")):
        files.append(("files", ("видимый-" + p.name, p.read_bytes(), "text/csv")))
        # Отдельная выгрузка TPA-02 за S02. Новый файл имеет произвольное имя.
        with (DATA / "advanced" / p.name).open(encoding="utf-8-sig", newline="") as f:
            rows = csv.DictReader(f)
            data = io.StringIO()
            writer = csv.DictWriter(data, fieldnames=rows.fieldnames)
            writer.writeheader()
            writer.writerows(row for row in rows if row["shift_id"] == "S02")
        files.append(("files", ("закрытый-" + p.name, data.getvalue().encode(), "text/csv")))
    owner, operator = as_user("sergey"), as_user("dmitry")
    base = URL.split("/sources/")[0]
    preview = owner.post(base + "/imports/preview", data={"source": slug}, files=files)
    preview.raise_for_status()
    batch_id = preview.json()["batch_id"]
    owner.post(f"{base}/imports/{batch_id}/commit").raise_for_status()

    def check_visibility():
        detail = operator.get(f"{base}/sources/{slug}").json()
        assert len(detail["files"]) == 7
        assert all(f["filename"].startswith("видимый-") for f in detail["files"])
        assert detail["records_by_schema"]["cycles"] == 720 and detail["duplicate_records"] is None
        (batch,) = next(s["batches"] for s in operator.get(base + "/sources").json()["data"] if s["slug"] == slug)
        assert batch["new_records"] == 734 and len(batch["files"]) == 7
        assert all(name.startswith("видимый-") for name in batch["files"])

    check_visibility()
    with dbmod.session_factory().begin() as db:
        batch = db.get(ImportBatch, batch_id)
        batch.report = {k: v for k, v in batch.report.items() if k != "machines"}
    check_visibility()
    assert as_user("bob").get(f"{base}/sources/{slug}").status_code == 404
