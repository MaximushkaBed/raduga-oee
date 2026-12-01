"""Приём от двух внешних отправителей и восстановление потока после перерыва связи."""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier
from uuid import uuid4

from sqlalchemy import select

from app.db import session as db
from app.db.models.sources import RawRecord

ORG = "/api/v1/organizations/raduga-demo"
STREAM = f"{ORG}/streams/stream-01/events"


def event(shift, kind, **fields):
    return {"type": kind, "row": {"machine_id": "TPA-02", "shift_id": shift, **fields}}


def start(shift):
    return event(
        shift,
        "shift",
        product="Крышка",
        start="2026-11-10T08:00:00+05:00",
        end="2026-11-10T16:00:00+05:00",
        planned_seconds=28800,
        ideal_cycle_s=24,
        active_cavities=4,
        target_good=3600,
    )


def test_episode_window_advances_with_machine_facts(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    cycle_end = "2026-11-10T08:01:00+05:00"
    planned_end = "2026-11-10T16:00:00+05:00"
    events = [
        start(shift),
        event(shift, "cycle", cycle_no=1, end=cycle_end, duration_s=40, produced=4),
        event(shift, "planned_break", start="2026-11-10T12:00:00+05:00", end="2026-11-10T12:30:00+05:00"),
    ]
    client.post(STREAM, json={"events": events}).raise_for_status()
    rows = client.get(f"{ORG}/shifts", params={"source": "stream-01"}).json()["data"]
    sid = next(row["id"] for row in rows if row["external_id"] == shift)
    url = f"{ORG}/shifts/{sid}/episodes/1"
    assert client.get(url).json()["window"]["end"] == cycle_end
    later = "2026-11-10T08:04:00+05:00"
    message = event(shift, "message", record_id="m1", time=later, message="Наблюдение")
    client.post(STREAM, json={"events": [message]}).raise_for_status()
    assert client.get(url).json()["window"]["end"] == later
    client.post(STREAM, json={"events": [event(shift, "shift_end", end=planned_end)]}).raise_for_status()
    assert client.get(url).json()["window"]["end"] == "2026-11-10T08:11:00+05:00"


def test_dashboard_keeps_stream_horizons_separate_per_machine(as_user):
    client = as_user("sergey")
    code = uuid4().hex
    opening = start(code)
    begin, end = opening["row"]["start"], opening["row"]["end"]
    state = event(code, "state_change", record_id="gap", start=begin, state="NO_SIGNAL")
    finished = event(code, "shift_end", end=end)
    # Один номер смены у двух станков. На первом уже получено закрытие, на втором — только факты начала.
    closed_machine = [{**e, "row": {**e["row"], "machine_id": "TPA-01"}} for e in (opening, state, finished)]
    client.post(STREAM, json={"events": closed_machine + [opening, state]}).raise_for_status()

    def rows():
        response = client.get(f"{ORG}/analytics/dashboard", params={"source": "stream-01"})
        response.raise_for_status()
        return {r["machine"]: r for r in response.json()["shifts"] if r["shift"] == code}

    data = rows()
    assert not data["TPA-01"]["open"] and data["TPA-01"]["no_signal_seconds"] == 8 * 3600
    assert data["TPA-02"]["open"] and data["TPA-02"]["no_signal_seconds"] == 0
    # Плановый перерыв и заметка сотрудника не означают доставку телеметрии из будущего.
    client.post(
        f"{ORG}/notes",
        json={"shift_id": data["TPA-02"]["shift_id"], "start": begin, "end": end, "comment": "Сменное задание"},
    ).raise_for_status()
    pause = event(code, "planned_break", start="2026-11-10T12:00:00+05:00", end="2026-11-10T12:30:00+05:00")
    packets = [
        (pause, 0),
        (event(code, "cycle", cycle_no=1, end="2026-11-10T08:01:00+05:00", duration_s=24, produced=4), 60),
        (event(code, "message", record_id="m1", time="2026-11-10T08:03:00+05:00", message="Нет связи"), 180),
        (event(code, "note", record_id="n1", start=begin, end="2026-11-10T08:06:00+05:00", comment="Осмотр"), 360),
    ]
    for packet, elapsed in packets:
        client.post(STREAM, json={"events": [packet]}).raise_for_status()
        row = rows()["TPA-02"]
        assert row["open"] and row["no_signal_seconds"] == elapsed and row["stop_seconds"] == 0
        assert row["oee"] is None


def test_concurrent_gateways_receive_durable_receipts(as_user):
    shift = uuid4().hex
    clients = [as_user("sergey"), as_user("sergey")]
    clients[0].post(STREAM, json={"events": [start(shift)]}).raise_for_status()
    gate = Barrier(2)
    common = event(shift, "message", record_id="shared", time="2026-11-10T08:03:00+05:00", message="Общий сигнал")

    def publish(index):
        distinct = event(shift, "message", record_id=str(index), time="2026-11-10T08:04:00+05:00", message="Замер")
        gate.wait(timeout=10)
        response = clients[index].post(STREAM, json={"events": [common, distinct]})
        response.raise_for_status()
        return response.json()

    with ThreadPoolExecutor(max_workers=2) as workers:
        receipts = list(workers.map(publish, range(2)))
    assert sorted((r["accepted"], r["duplicate"]) for r in receipts) == [(1, 1), (2, 0)]
    with db.session_factory()() as session:
        seqs = session.scalars(select(RawRecord.seq).where(RawRecord.record_key.like(f"TPA-02|{shift}|%"))).all()
        assert len(seqs) == len(set(seqs)) == 3


def test_late_delivery_and_batch_rollback(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    state = event(shift, "state_change", record_id="s1", start="2026-11-10T08:05:00+05:00", state="RUN")
    client.post(STREAM, json={"events": [start(shift), state]}).raise_for_status()
    cycle = event(shift, "cycle", cycle_no=1, end="2026-11-10T08:03:00+05:00", duration_s=24, produced=4)
    # Переход назад отклоняет всю пачку, включая валидный цикл перед ним.
    late_state = event(shift, "state_change", record_id="s0", start="2026-11-10T08:01:00+05:00", state="STOP")
    bad = client.post(STREAM, json={"events": [cycle, late_state]})
    assert bad.status_code == 422
    assert bad.json()["error"]["details"] == {"event": 1, "code": "state_out_of_order", "field": "start"}
    finish = event(shift, "shift_end", end="2026-11-10T16:00:00+05:00")
    client.post(STREAM, json={"events": [finish]}).raise_for_status()
    # После восстановления связи старый цикл сохраняет время станка. Потеря квитанции допускает повтор.
    for accepted in (1, 0):
        response = client.post(STREAM, json={"events": [cycle]})
        response.raise_for_status()
        assert response.json() == {"accepted": accepted, "duplicate": 1 - accepted}
    records = client.get(f"{ORG}/sources/stream-01/records", params={"schema": "cycles", "shift": shift})
    records.raise_for_status()
    assert [r["payload"]["end"] for r in records.json()["data"]] == [cycle["row"]["end"]]
    refused = client.post(STREAM, json={"events": [late_state]})
    assert refused.status_code == 422 and refused.json()["error"]["details"]["code"] == "shift_closed"


def test_cycle_restart_keeps_replay_identity_and_receipt_times(as_user):
    shift = uuid4().hex
    client = as_user("sergey")
    first = event(shift, "cycle", cycle_no=1, end="2026-11-10T08:01:00+05:00", duration_s=24, produced=4)
    second = event(shift, "cycle", cycle_no=2, end="2026-11-10T08:05:00+05:00", duration_s=24, produced=4)
    # Шлюз присвоил номер по смене до отправки. Аппаратный счётчик в обоих сообщениях равен 1.
    first["row"].update(device_cycle_no=1, boot_id="A")
    second["row"].update(device_cycle_no=1, boot_id="B")
    records_url = f"{ORG}/sources/stream-01/records"
    params = {"schema": "cycles", "shift": shift}

    def publish(*events):
        return client.post(STREAM, json={"events": events})

    def records():
        response = client.get(records_url, params=params)
        response.raise_for_status()
        return response.json()["data"]

    # Сообщение первого запуска осталось в буфере и пришло позже события второго запуска.
    assert publish(start(shift), second).json() == {"accepted": 2, "duplicate": 0}
    before = records()
    assert publish(first, second).json() == {"accepted": 1, "duplicate": 1}
    received = records()
    assert received[0] == before[0]
    assert [r["payload"]["boot_id"] for r in received] == ["B", "A"]
    assert received[0]["seq"] < received[1]["seq"]
    for row in received:
        assert row["batch_id"] is None and row["available_at"] == row["ingested_at"]
        assert datetime.fromisoformat(row["ingested_at"]).tzinfo is not None
    assert [r["payload"]["end"] for r in received] == [second["row"]["end"], first["row"]["end"]]
    assert publish(second, first).json() == {"accepted": 0, "duplicate": 2}
    reused_number = {**second, "row": {**second["row"], "cycle_no": 1}}
    bad = publish(reused_number)
    assert bad.status_code == 422
    assert bad.json()["error"]["details"] == {"event": 0, "code": "conflict_existing_key", "field": "cycle_no"}
    assert records() == received


def test_invalid_input_is_rejected_before_ack(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    for message in ({"type": "cycle", "row": "invalid"}, {"type": "message", "row": {"machine_id": ["TPA-02"]}}):
        response = client.post(STREAM, json={"events": [message]})
        assert response.status_code == 422 and response.json()["error"]["code"] == "validation_error"
    oversized = client.post(STREAM, json={"events": [start(shift)] * 501})
    assert oversized.status_code == 422
    bad = event(shift, "message", record_id="r" * 65, time="2026-11-10T08:01:00+05:00", message="Сигнал")
    rejected = client.post(STREAM, json={"events": [start(shift), bad]})
    assert rejected.status_code == 422
    assert rejected.json()["error"]["details"] == {"event": 1, "code": "value_too_long", "field": "record_id"}
    retry = client.post(STREAM, json={"events": [start(shift)]})
    retry.raise_for_status()
    assert retry.json() == {"accepted": 1, "duplicate": 0}


def test_cycle_must_fit_its_shift_before_commit(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    first = event(shift, "cycle", cycle_no=1, end="2026-11-10T03:00:24Z", duration_s=24, produced=4)
    for end, duration, field in [
        ("2026-11-10T03:00:24Z", 24.000001, "duration_s"),
        ("2026-11-10T03:00:24Z", 1e300, "duration_s"),
        ("2026-11-10T03:00:24Z", 0.0000001, "duration_s"),
        ("2026-11-10T11:00:00.000001Z", 24, "end"),
    ]:
        invalid = event(shift, "cycle", cycle_no=2, end=end, duration_s=duration, produced=4)
        response = client.post(STREAM, json={"events": [start(shift), first, invalid]})
        assert response.status_code == 422
        assert response.json()["error"]["details"] == {"event": 2, "code": "outside_shift_window", "field": field}
    last = event(shift, "cycle", cycle_no=2, end="2026-11-10T11:00:00Z", duration_s=24, produced=4)
    accepted = client.post(STREAM, json={"events": [start(shift), first, last]})
    accepted.raise_for_status()
    assert accepted.json() == {"accepted": 3, "duplicate": 0}


def test_message_uses_machine_time_in_half_open_shift(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    opening = event(shift, "message", record_id="open", time="2026-11-10T03:00:00Z", message="Начало")
    # Обе границы смены заданы в +05:00, отправитель передаёт время станка в UTC.
    for outside, code in [
        ("2026-11-10T02:59:59.999999Z", "outside_shift_window"),
        ("2026-11-10T11:00:00Z", "outside_shift_window"),
        ("0001-01-01T00:00:00+05:00", "invalid_datetime"),
    ]:
        invalid = event(shift, "message", record_id="outside", time=outside, message="Чужая смена")
        response = client.post(STREAM, json={"events": [start(shift), opening, invalid]})
        assert response.status_code == 422
        assert response.json()["error"]["details"] == {"event": 2, "code": code, "field": "time"}

    finish = event(shift, "shift_end", end="2026-11-10T16:00:00+05:00")
    stop = event(shift, "state_change", record_id=shift, start=opening["row"]["time"], state="STOP")
    restart_at = "2026-11-10T10:59:59.999999Z"
    restart = event(shift, "state_change", record_id="run", start=restart_at, state="RUN")
    accepted = client.post(STREAM, json={"events": [start(shift), stop, opening, restart, finish]})
    accepted.raise_for_status()
    assert accepted.json() == {"accepted": 5, "duplicate": 0}
    late = event(shift, "message", record_id="last", time=restart_at, message="Конец")
    for expected in ({"accepted": 1, "duplicate": 0}, {"accepted": 0, "duplicate": 1}):
        response = client.post(STREAM, json={"events": [late]})
        response.raise_for_status()
        assert response.json() == expected

    # Сигнал ровно при запуске станка принят в эту смену и исключён из свидетельств закончившейся остановки.
    queue = client.get(f"{ORG}/events", params={"source": "stream-01"})
    queue.raise_for_status()
    stop_id = next(item["id"] for item in queue.json()["data"] if item["record_id"] == shift)
    card = client.get(f"{ORG}/events/{stop_id}")
    card.raise_for_status()
    assert [record["record_id"] for record in card.json()["evidence"]] == ["open"]


def test_note_and_planned_break_intervals_are_atomic(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    opening = "2026-11-10T03:00:00Z"
    closing = "2026-11-10T11:00:00Z"
    for kind, extra in (("note", {"record_id": "n1", "comment": "Наблюдение"}), ("planned_break", {})):
        for begin, end, field in (
            ("2026-11-10T02:59:59.999999Z", closing, "start"),
            (opening, "2026-11-10T11:00:00.000001Z", "end"),
        ):
            invalid = event(shift, kind, start=begin, end=end, **extra)
            response = client.post(STREAM, json={"events": [start(shift), invalid]})
            assert response.status_code == 422
            assert response.json()["error"]["details"] == {"event": 1, "code": "outside_shift_window", "field": field}

    # Пакеты с ошибками не создали смену. Уже после её закрытия могут поступить записи о фактическом интервале.
    close = event(shift, "shift_end", end=closing)
    response = client.post(STREAM, json={"events": [start(shift), close]})
    response.raise_for_status()
    assert response.json() == {"accepted": 2, "duplicate": 0}
    records = [
        event(shift, "note", record_id="n1", start=opening, end=closing, comment="Наблюдение за смену"),
        event(shift, "planned_break", start="2026-11-10T10:45:00Z", end=closing),
    ]
    for expected in ({"accepted": 2, "duplicate": 0}, {"accepted": 0, "duplicate": 2}):
        response = client.post(STREAM, json={"events": records})
        response.raise_for_status()
        assert response.json() == expected


def test_stream_uses_typed_cycle_and_break_keys(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    cycle = event(shift, "cycle", cycle_no="01", end="2026-11-10T08:03:00+05:00", duration_s=24, produced=4)
    pause = event(shift, "planned_break", start="2026-11-10T08:04:00+05:00", end="2026-11-10T08:05:00+05:00")
    original = [start(shift), cycle, pause]
    for expected in ({"accepted": 3, "duplicate": 0}, {"accepted": 0, "duplicate": 3}):
        receipt = client.post(STREAM, json={"events": original})
        assert receipt.json() == expected
    for record, changes in ((cycle, {"cycle_no": 1}), (pause, {"start": "2026-11-10T03:04:00Z"})):
        alias = {"type": record["type"], "row": {**record["row"], **changes}}
        rejected = client.post(STREAM, json={"events": [alias]})
        assert rejected.status_code == 422
        assert rejected.json()["error"]["details"]["code"] == "conflict_existing_key"


def test_explicit_state_end_preserves_gap(as_user):
    client = as_user("sergey")
    shift = uuid4().hex
    stop = event(shift, "state_change", record_id="s1", start="2026-11-10T08:00:00+05:00", state="STOP")
    finish = event(shift, "state_end", record_id="s1", end="2026-11-10T08:10:00+05:00")
    wrong = event(shift, "state_end", record_id="s2", end=finish["row"]["end"])
    result = client.post(STREAM, json={"events": [start(shift), stop, wrong]})
    assert result.status_code == 422 and result.json()["error"]["details"]["code"] == "state_not_open"
    result = client.post(STREAM, json={"events": [start(shift), stop, finish, finish]})
    assert result.json() == {"accepted": 3, "duplicate": 1}
    late = event(shift, "state_change", record_id="s2", start="2026-11-10T08:09:00+05:00", state="RUN")
    rejected = client.post(STREAM, json={"events": [late]})
    assert rejected.status_code == 422 and rejected.json()["error"]["details"]["code"] == "state_out_of_order"
    late["row"]["start"] = "2026-11-10T08:15:00+05:00"
    assert client.post(STREAM, json={"events": [late]}).json() == {"accepted": 1, "duplicate": 0}


def test_raw_lookup_applies_machine_scope_and_normalized_ids_before_limit(as_user):
    master, operator = as_user("sergey"), as_user("dmitry")
    shift, record = uuid4().hex, uuid4().hex
    events = []
    for machine in ("TPA-02", "\tTPA-01\u00a0"):
        header = start(shift)
        msg = event(shift, "message", record_id=f" {record} ", time="2026-11-10T08:06:00+05:00", message="Сигнал")
        for item in (header, msg):
            item["row"]["shift_id"] = f" {shift} "
            item["row"]["machine_id"] = machine
        events.extend([header, msg])
    assert master.post(STREAM, json={"events": events}).json()["accepted"] == 4
    response = operator.get(
        f"{ORG}/sources/stream-01/records",
        params={"schema": "messages", "shift": shift, "record_id": record, "limit": 1},
    )
    response.raise_for_status()
    assert [item["payload"] for item in response.json()["data"]] == [events[-1]["row"]]
    params = {"schema": "messages", "shift": shift, "record_id": record, "machine": "TPA-02"}
    original = master.get(f"{ORG}/sources/stream-01/records", params=params)
    assert [item["payload"] for item in original.json()["data"]] == [events[1]["row"]]
    assert operator.get(f"{ORG}/sources/stream-01/records", params=params).status_code == 404


def test_unrepresentable_norm_is_rejected_before_writing_shift(as_user):
    client = as_user("sergey")
    for ideal, cavities in ((1e308, 1), (5e-324, 2), (1e-310, 1)):
        shift = uuid4().hex
        header = start(shift)
        header["row"].update(ideal_cycle_s=ideal, active_cavities=cavities)
        rejected = client.post(STREAM, json={"events": [header]})
        assert rejected.status_code == 422
        assert rejected.json()["error"]["details"] == {
            "event": 0,
            "field": "ideal_cycle_s",
            "code": "unrepresentable_rate",
        }
        assert client.post(STREAM, json={"events": [start(shift)]}).json()["accepted"] == 1


def test_queue_assigns_after_midnight_stop_to_shift_day(as_user):
    """Сводка ночной смены и её очередь относят остановку после полуночи к одному дню."""
    client = as_user("sergey")
    shift = uuid4().hex
    header = start(shift)
    header["row"].update(start="2026-12-01T22:00:00+05:00", end="2026-12-02T06:00:00+05:00")
    stopped = event(shift, "state_change", record_id="night-stop", start="2026-12-02T01:00:00+05:00", state="STOP")
    resumed = event(shift, "state_change", record_id="resumed", start="2026-12-02T01:30:00+05:00", state="RUN")
    client.post(STREAM, json={"events": [header, stopped, resumed]}).raise_for_status()
    summary = client.get(f"{ORG}/overview", params={"source": "stream-01", "date": "2026-12-01"}).json()
    params = summary["pending_events"]["filters"]
    queue = client.get(f"{ORG}/events", params=params).json()
    assert [row["shift"] for row in queue["data"]] == [shift]
    assert client.get(f"{ORG}/events", params={**params, "date": "2026-12-02"}).json()["total"] == 0
