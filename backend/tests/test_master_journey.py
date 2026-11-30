"""Путь мастера через HTTP: импорт, расчёт S01, решение по остановке и повтор поставки.

S10 проверяет чтение неполной смены с потерей связи и частичной сводкой ОТК.
"""

import uuid
from pathlib import Path

import pytest
from sqlalchemy import select

from app.db import session as dbmod
from app.db.models.accounts import Organization
from app.db.models.sources import DataSource

ORG_SLUG = "raduga-demo"
ORG = f"/api/v1/organizations/{ORG_SLUG}"
S01_DIR = Path(__file__).resolve().parents[2] / "spec" / "data" / "participant" / "basic" / "S01"

# Состав basic/S01 по схемам — строк данных без заголовка.
S01_ROWS = {"shifts": 1, "states": 7, "cycles": 720, "quality": 1, "messages": 2, "notes": 2, "planned_breaks": 1}
S01_TOTAL = sum(S01_ROWS.values())  # 734


@pytest.fixture(scope="module")
def journey_source(database):
    """Отдельный пустой источник импорта демо-организации; возвращает его slug."""
    slug = f"journey-{uuid.uuid4().hex[:8]}"
    # Штатный API принимает CSV, а источники для тестовых организаций создаёт начальное заполнение.
    with dbmod.session_factory()() as s:
        org = s.scalar(select(Organization).where(Organization.slug == ORG_SLUG))
        s.add(DataSource(organization_id=org.id, slug=slug, title="Регрессия пути мастера", kind="import"))
        s.commit()
    return slug


def _s01_files():
    """Файлы S01 в виде multipart-полей files, как их отправляет экран импорта."""
    return [("files", (p.name, p.read_bytes(), "text/csv")) for p in sorted(S01_DIR.glob("*.csv"))]


def _preview(c, source):
    r = c.post(f"{ORG}/imports/preview", data={"source": source}, files=_s01_files())
    assert r.status_code == 200, r.text
    return r.json()


def _commit(c, batch_id):
    r = c.post(f"{ORG}/imports/{batch_id}/commit")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "committed"
    return r.json()["report"]


def _shifts(c, source):
    r = c.get(f"{ORG}/shifts", params={"source": source})
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _events(c, source, shift_id):
    r = c.get(f"{ORG}/events", params={"source": source, "shift": shift_id})
    assert r.status_code == 200, r.text
    return {e["record_id"]: e for e in r.json()["data"]}


def _event(c, event_id):
    r = c.get(f"{ORG}/events/{event_id}")
    assert r.status_code == 200, r.text
    return r.json()


def _training_d0(c):
    """Снимок решения по S01-D0 учебного training-01 — для проверки, что чужой источник не задет."""
    s01 = next(s for s in _shifts(c, "training-01") if s["external_id"] == "S01")
    d0 = _event(c, _events(c, "training-01", s01["id"])["S01-D0"]["id"])
    return {"id": d0["id"], "version": d0["version"], "decision": d0["decision"]}


def test_master_journey_import_decide_reimport(as_user, journey_source):
    src = journey_source
    c = as_user("sergey")  # владелец и мастер участка plastics: импорт и решение на TPA-01 разрешены
    assert _shifts(c, src) == []
    training_before = _training_d0(c)

    # 1. Предпросмотр: всё новое, без ошибок; в аналитику ещё ничего не попало.
    preview = _preview(c, src)
    report = preview["report"]
    assert report["can_commit"] is True and report["errors"] == []
    assert report["new_records"] == S01_TOTAL
    for schema, rows in S01_ROWS.items():
        assert report["counts"][schema] == {"rows": rows, "new": rows, "duplicate": 0, "conflict": 0}, schema
    assert [(x["machine"], x["shift"], x["status"]) for x in report["shifts"]] == [("TPA-01", "S01", "new")]
    assert _shifts(c, src) == []

    # 2. Принятие пакета.
    first_batch = preview["batch_id"]
    assert _commit(c, first_batch)["new_records"] == S01_TOTAL

    # 3. Показатели смены: 1368 годных, OEE 76 % — и в списке смен, и в разборе.
    [row] = _shifts(c, src)
    assert row["external_id"] == "S01" and row["machine"] == "TPA-01" and row["source"] == src
    assert row["complete"] is True and row["good"] == 1368 and row["oee"] == pytest.approx(0.76)
    assert row["pending_events"] == 2
    shift_id = row["id"]
    analysis = c.get(f"{ORG}/shifts/{shift_id}/analysis").json()
    mt = analysis["metrics"]
    assert analysis["context"]["source"] == src
    assert (mt["planned_seconds"], mt["run_seconds"], mt["stop_seconds"]) == (27000, 24000, 3000)
    assert (mt["produced"], mt["rejected"], mt["good"]) == (1440, 72, 1368)
    assert mt["oee"] == pytest.approx(0.76)
    assert analysis["basis"]["oee"]["good_units"] == 1368
    metrics_before = {k: mt[k] for k in ("good", "oee", "stop_seconds", "run_seconds", "no_signal_seconds")}

    # 4. Свидетельства реальной остановки S01-D0: 30 минут, сообщение станка и запись мастера.
    events = _events(c, src, shift_id)
    assert set(events) == {"S01-D0", "S01-D2"}
    d0 = _event(c, events["S01-D0"]["id"])
    assert d0["source"] == src and d0["machine"] == "TPA-01"
    assert d0["duration_seconds"] == 1800
    assert d0["start"].startswith("2026-11-01T09:40") and d0["end"].startswith("2026-11-01T10:10")
    assert [(e["record_id"], e["kind"]) for e in d0["evidence"]] == [
        ("S01-A0", "controller_message"),
        ("S01-N0", "master_note"),
    ]
    assert d0["evidence"][0]["text"] == "Зафиксировано падение давления в контуре"
    assert d0["review_status"] == "pending" and d0["decision"] is None and d0["version"] == 0
    assert d0["permissions"]["decide"] is True
    # «Открыть в источнике»: свидетельство — строка именно этого пакета, а не копия из training-01.
    raw = c.get(f"{ORG}/sources/{src}/records", params={"schema": "messages", "record_id": "S01-A0"}).json()["data"]
    assert [(r["filename"], r["row"], r["batch_id"]) for r in raw] == [("messages.csv", 2, first_batch)]

    # 5. Решение мастера: перераспределяет минуты простоя, но не меняет итоги смены.
    r = c.put(
        f"{ORG}/events/{d0['id']}/decision",
        json={"category": "failure", "comment": "Течь в контуре, устранена", "expected_version": 0},
        headers={"Idempotency-Key": f"journey-{uuid.uuid4().hex}"},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    decision = body["decision"]
    assert decision["category"] == "failure" and decision["revision"] == 1
    assert decision["author"] == "Сергей Волков"
    cats = body["downtime_by_category_seconds"]
    assert body["allocation"] == {"from_category": "pending", "to_category": "failure", "seconds": 1800}
    assert (cats["failure"], cats["pending"], cats["total"]) == (1800, 1200, 3000)
    assert body["invariants"]["stop_seconds"] == 3000 and body["invariants"]["oee"] == pytest.approx(0.76)
    assert body["pending_count"] == 1

    # 6. Повтор импорта тех же файлов: всё — дубликаты, принятие ничего не добавляет;
    #    повторное «Принять» первого пакета возвращает прежний отчёт.
    again = _preview(c, src)
    assert again["batch_id"] != first_batch
    assert again["report"]["can_commit"] is True and again["report"]["errors"] == []
    assert again["report"]["new_records"] == 0
    for schema, rows in S01_ROWS.items():
        assert again["report"]["counts"][schema] == {"rows": rows, "new": 0, "duplicate": rows, "conflict": 0}, schema
    assert _commit(c, again["batch_id"])["new_records"] == 0
    assert _commit(c, first_batch)["new_records"] == S01_TOTAL
    batches = next(s for s in c.get(f"{ORG}/sources").json()["data"] if s["slug"] == src)["batches"]
    assert sorted((b["status"], b["new_records"]) for b in batches) == [("committed", 0), ("committed", S01_TOTAL)]

    # 7. После повтора: та же единственная смена, те же события и метрики, решение мастера сохранено.
    [row_after] = _shifts(c, src)
    assert row_after["id"] == shift_id and row_after["pending_events"] == 1
    assert row_after["good"] == 1368 and row_after["oee"] == pytest.approx(0.76)
    analysis_after = c.get(f"{ORG}/shifts/{shift_id}/analysis").json()
    assert {k: analysis_after["metrics"][k] for k in metrics_before} == metrics_before
    assert analysis_after["downtime_by_category_seconds"] == body["downtime_by_category_seconds"]
    events_after = _events(c, src, shift_id)
    assert {k: v["id"] for k, v in events_after.items()} == {k: v["id"] for k, v in events.items()}
    d0_after = _event(c, d0["id"])
    assert d0_after["version"] == 1 and d0_after["review_status"] == "confirmed"
    assert d0_after["decision"] == decision
    assert [h["revision"] for h in d0_after["decision_history"]] == [1]
    assert [e["record_id"] for e in d0_after["evidence"]] == ["S01-A0", "S01-N0"]
    raw_after = c.get(f"{ORG}/sources/{src}/records", params={"schema": "messages", "record_id": "S01-A0"}).json()
    assert [r["batch_id"] for r in raw_after["data"]] == [first_batch]

    # 8. Решение в новом источнике не задело одноимённую остановку учебного training-01.
    assert _training_d0(c) == training_before


def test_original_s10_no_signal_and_unknown_oee(as_user):
    c = as_user("anna")  # руководитель: только чтение, побочных эффектов нет
    s10 = next(s for s in _shifts(c, "training-01") if s["external_id"] == "S10")
    assert s10["machine"] == "TPA-02" and s10["complete"] is False
    assert s10["no_signal_seconds"] == 6000  # 100 минут без связи
    assert s10["oee"] is None and s10["fulfillment"] is None
    assert s10["incomplete_reasons"] == ["no_signal", "quality_partial_scope"]
    assert s10["good"] == 2757  # годные из сводки ОТК известны; неизвестен именно итоговый OEE

    analysis = c.get(f"{ORG}/shifts/{s10['id']}/analysis").json()
    mt = analysis["metrics"]
    assert mt["complete"] is False and mt["no_signal_seconds"] == 6000
    assert mt["coverage"] == pytest.approx(21000 / 27000)
    assert (mt["availability"], mt["performance"], mt["quality"], mt["oee"]) == (None, None, None, None)
    assert mt["quality_scope"] == "observed_cycles_only"
    assert analysis["basis"] is None  # формулу без полной смены не раскрываем — OEE неизвестен, а не 0
    gaps = [st for st in analysis["states"] if st["state"] == "NO_SIGNAL"]
    assert [(g["record_id"], g["start"][11:16], g["end"][11:16]) for g in gaps] == [("S10-G", "12:08", "13:48")]
