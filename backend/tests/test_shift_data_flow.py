"""От внешнего станка до отчёта смены и ответа мастера: время, полнота, минуты по причинам."""

from io import BytesIO
from uuid import uuid4

import pytest
from openpyxl import load_workbook

ORG = "/api/v1/organizations/raduga-demo"


def test_accounting_acceptance_requires_a_dated_receipt():
    from pydantic import ValidationError

    from app.reporting.schemas import AccountingSummary

    ready = {"readiness": "ready", "pending_events": 0, "downtime_by_category_seconds": {"total": 0, "pending": 0}}
    assert AccountingSummary(**ready).exchange_status == "not_connected"
    receipt = {"reference": "TEST-42", "accepted_at": "2026-11-10T09:15:00+05:00"}
    assert AccountingSummary(**ready, receipt=receipt).exchange_status == "accepted"
    with pytest.raises(ValidationError):
        AccountingSummary(**ready, receipt={"reference": "TEST-42"})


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
    assert analysis["accounting"]["readiness"] == "open"
    assert analysis["accounting"]["receipt"] is None
    assert analysis["metrics"]["coverage"] is None
    # Остановка длится с 08:10 до 09:00, включая десятиминутный плановый перерыв.
    publish(
        ("planned_break", dict(start="2026-11-10T08:30:00+05:00", end="2026-11-10T08:40:00+05:00")),
        ("quality", dict(scope="whole_shift", produced=0, rejected=0)),
        ("state_end", dict(record_id="r", end=end)),
    )
    awaiting = client.get(url).json()["metrics"]
    assert awaiting["open"] and "missing_shift_end" in awaiting["incomplete_reasons"]
    listed = client.get(f"{ORG}/shifts", params={"source": "stream-01"}).json()["data"]
    row = next(s for s in listed if s["id"] == shift_id)
    for key in ("open", "incomplete_reasons", "good", "oee", "fulfillment", "no_signal_seconds"):
        assert row[key] == awaiting[key]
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
    assert final["accounting"]["readiness"] == "incomplete"
    assert final["accounting"]["downtime_by_category_seconds"]["other"] == 2400

    def workbook():
        exported = client.get(f"{ORG}/shifts/{shift_id}/accounting.xlsx")
        exported.raise_for_status()
        return load_workbook(BytesIO(exported.content))

    assert event["planned_stop_seconds"] == 2400
    revised = client.put(
        f"{ORG}/events/{event['id']}/decision",
        json={"expected_version": 1, "category": "failure", "comment": "=1+1"},
    )
    revised.raise_for_status()
    book = workbook()
    summary = dict(book.worksheets[0].values)
    assert summary["Поломка, мин"] == summary["Всего простоя по учтённой части, мин"] == 40
    assert summary["Иное, мин"] == 0
    detail = list(book.worksheets[1].rows)[1]
    assert [cell.value for cell in detail[3:]] == [40, "Поломка", 2, "=1+1"]
    assert detail[-1].data_type == "s"
    client.post(
        f"{ORG}/notes",
        json={
            "shift_id": shift_id,
            "start": event["start"],
            "end": event["end"],
            "comment": "Появились новые сведения",
        },
    ).raise_for_status()
    stale = workbook()
    assert stale.worksheets[1].max_row == 1
    summary = dict(stale.worksheets[0].values)
    assert summary["Незавершённые разборы"] == 1 and summary["На проверке, мин"] == 40


def test_shift_history_cutoff_requires_timezone(as_user):
    response = as_user("sergey").get(f"{ORG}/shifts", params={"source": "training-01", "until": "2026-11-10T09:00"})
    assert response.status_code == 422 and "query.until" in response.json()["error"]["details"]["fields"]


def test_late_facts_after_shift_end_reach_comparison_and_investigation(as_user):
    client = as_user("sergey")
    external_id = uuid4().hex
    source = "stream-01"
    begin = "2026-11-11T08:00:00+05:00"
    restart = "2026-11-11T08:00:30+05:00"
    end = "2026-11-11T08:02:00+05:00"

    def publish(*events):
        rows = [
            {"type": kind, "row": {"machine_id": "TPA-01", "shift_id": external_id, **fields}}
            for kind, fields in events
        ]
        response = client.post(f"{ORG}/streams/{source}/events", json={"events": rows})
        response.raise_for_status()
        return response.json()

    publish(
        (
            "shift",
            dict(
                product="Корпус",
                start=begin,
                end=end,
                planned_seconds=120,
                ideal_cycle_s=30,
                active_cavities=1,
                target_good=4,
            ),
        ),
        ("state_change", dict(record_id="stop", start=begin, state="STOP")),
        ("state_change", dict(record_id="run", start=restart, state="RUN")),
        ("shift_end", dict(end=end)),
    )
    shifts = client.get(f"{ORG}/shifts", params={"source": source}).json()["data"]
    shift_id = next(s["id"] for s in shifts if s["external_id"] == external_id)
    analysis_url = f"{ORG}/shifts/{shift_id}/analysis"
    analysis = client.get(analysis_url).json()
    assert analysis["metrics"]["incomplete_reasons"] == ["quality_missing"]
    [stop] = analysis["events"]
    event_url = f"{ORG}/events/{stop['id']}"
    client.put(event_url + "/decision", json={"expected_version": 0, "category": "other"}).raise_for_status()

    def compare():
        return client.post(f"{ORG}/scenario-comparisons", json={"shift_id": shift_id})

    publish(("quality", dict(scope="whole_shift", produced=2, rejected=0)))
    mt = client.get(analysis_url).json()["metrics"]
    assert mt["complete"] and mt["good"] == 2 and mt["oee"] == 0.5
    assert mt["cycles_produced"] == 0 and "cycles_quality_mismatch" in mt["diagnostics"]
    assert compare().json()["error"]["code"] == "cycles_quality_mismatch"

    publish(("cycle", dict(cycle_no=1, end="2026-11-11T08:01:30+05:00", duration_s=60, produced=1)))
    partial = compare()
    assert partial.status_code == 422 and partial.json()["error"]["code"] == "cycles_quality_mismatch"

    # Позднее сообщение относится к уже разобранной остановке по времени станка.
    last = ("cycle", dict(cycle_no=2, end=end, duration_s=30, produced=1))
    alarm = ("message", dict(record_id="alarm", time=begin, message="Сбой привода"))
    assert publish(last, alarm) == {"accepted": 2, "duplicate": 0}
    assert publish(last, alarm) == {"accepted": 0, "duplicate": 2}
    result = compare()
    result.raise_for_status()
    assert result.json()["scenario"]["good"] == 3 and result.json()["delta_good"] == 1
    mt = client.get(analysis_url).json()["metrics"]
    assert mt["cycles_produced"] == mt["good"] == 2 and mt["oee"] == 0.5
    assert "cycles_quality_mismatch" not in mt["diagnostics"]
    card = client.get(event_url).json()
    assert [r["record_id"] for r in card["evidence"]] == ["alarm"]
    assert card["review_status"] == "needs_review" and card["decision"]["revision"] == 1
    overview = client.get(f"{ORG}/overview", params={"source": source, "date": "2026-11-11"}).json()
    row = next(r for r in overview["machines"] if r["shift_id"] == shift_id)
    assert (row["good"], row["oee"], row["stop_seconds"], row["pending_events"]) == (2, 0.5, 30, 1)
    # Та же остановка остаётся вне возвращаемого времени, пока мастер не подтвердит новую версию.
    body = {"variants": [{"stop_percent": 100, "pace_percent": 0}, {"stop_percent": 100, "pace_percent": 100}]}
    path = f"{ORG}/shifts/{shift_id}/plan-options"
    stale = client.post(path, json=body).json()
    assert stale["confirmed_stop_seconds"] == 0
    client.put(event_url + "/decision", json={"expected_version": 1, "category": "failure"}).raise_for_status()
    revised = client.post(path, json=body).json()
    assert revised["confirmed_stop_seconds"] == 30
    assert [row["good"] for row in revised["variants"]] == [3, 4]
