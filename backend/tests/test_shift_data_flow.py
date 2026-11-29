"""От внешнего станка до отчёта смены и ответа мастера: время, полнота, минуты по причинам."""

from uuid import uuid4

import pytest

ORG = "/api/v1/organizations/raduga-demo"


def test_external_shift_coverage_and_decision_minutes(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    start = "2026-11-10T08:00:00+05:00"
    end = "2026-11-10T09:00:00+05:00"

    def publish(*events):
        rows = [{"type": kind, "row": {"machine_id": "TPA-01", "shift_id": shift, **fields}} for kind, fields in events]
        client.post(f"{ORG}/streams/stream-01/events", json={"events": rows}).raise_for_status()

    publish(
        (
            "shift",
            dict(
                product="Тест",
                start=start,
                end=end,
                planned_seconds=3000,
                ideal_cycle_s=30,
                active_cavities=1,
                target_good=100,
            ),
        )
    )
    shifts = client.get(f"{ORG}/shifts", params={"source": "stream-01"})
    shift_id = next(s["id"] for s in shifts.json()["data"] if s["external_id"] == shift)
    url = f"{ORG}/shifts/{shift_id}/analysis"
    initial = client.get(url).json()["metrics"]
    assert initial["open"] and initial["live"]["as_of"] == start and initial["live"]["coverage"] is None
    # Сигнал в 08:20 подтверждает горизонт. Между 08:00 и 08:10 состояние неизвестно.
    publish(
        ("state_change", dict(record_id="r", start="2026-11-10T08:10:00+05:00", state="STOP")),
        ("message", dict(record_id="m", time="2026-11-10T08:20:00+05:00", message="Наблюдение")),
    )
    analysis = client.get(url).json()
    live = analysis["metrics"]["live"]
    assert live["coverage"] == 0.5 and live["unrecorded_seconds"] == 600
    assert analysis["downtime_by_category_seconds"]["pending"] == 600
    assert analysis["metrics"]["coverage"] is None
    # Остановка длится с 08:10 до 09:00, включая десятиминутный плановый перерыв.
    publish(
        ("planned_break", dict(start="2026-11-10T08:30:00+05:00", end="2026-11-10T08:40:00+05:00")),
        ("quality", dict(scope="whole_shift", produced=0, rejected=0)),
        ("state_end", dict(record_id="r", end=end)),
    )
    awaiting = client.get(url).json()["metrics"]
    assert awaiting["open"] and "missing_shift_end" in awaiting["incomplete_reasons"]
    publish(("shift_end", dict(end=end)))
    analysis = client.get(url).json()
    mt = analysis["metrics"]
    assert not mt["open"] and not mt["complete"]
    assert mt["coverage"] == pytest.approx(0.8) and mt["unrecorded_seconds"] == 600
    assert mt["no_signal_seconds"] == 0 and mt["oee"] is None and mt["fulfillment"] is None
    assert mt["incomplete_reasons"] == ["state_data_missing"]
    event = analysis["events"][0]
    assert event["duration_seconds"] == 3000
    assert mt["stop_seconds"] == analysis["downtime_by_category_seconds"]["pending"] == 2400
    response = client.put(
        f"{ORG}/events/{event['id']}/decision",
        json={"expected_version": 0, "category": "other"},
        headers={"Idempotency-Key": uuid4().hex},
    )
    response.raise_for_status()
    final = client.get(url).json()
    assert response.json()["downtime_by_category_seconds"] == final["downtime_by_category_seconds"]
    assert final["downtime_by_category_seconds"]["other"] == response.json()["invariants"]["stop_seconds"] == 2400


def test_shift_history_cutoff_requires_timezone(as_user):
    response = as_user("sergey").get(f"{ORG}/shifts", params={"source": "training-01", "until": "2026-11-10T09:00"})
    assert response.status_code == 422 and "query.until" in response.json()["error"]["details"]["fields"]
