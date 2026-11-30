"""Похожие остановки на реальном учебном источнике. Решения и сигналы теста остаются в транзакции."""

from datetime import datetime, timedelta

from sqlalchemy import select

from app.db.crud.decisions import EventDecisions
from app.db.models.accounts import User
from app.db.models.investigations import MasterDecision
from app.db.models.shifts import ControllerMessage, Shift, StateObservation, StopEvent
from app.db.models.sources import DataSource
from app.db.session import session_factory
from app.investigations.evidence import evidence_hash
from app.investigations.similar import ConfirmedStopHistory

ORG = "/api/v1/organizations/raduga-demo"


def test_similar_stops_only_show_current_confirmations(as_user, capture_sql, monkeypatch):
    client = as_user("sergey")
    rows = client.get(f"{ORG}/events?source=training-01").json()["data"]
    ids = {row["record_id"]: row["id"] for row in rows}
    with session_factory()() as db:
        user = db.scalar(select(User.id).where(User.username == "sergey"))
        first, second, current = [db.get(StopEvent, ids[key]) for key in ("S01-D0", "S05-D2", "S07-D0")]

        def confirm(stop, comment):
            decision = MasterDecision(
                event_id=stop.id,
                revision=EventDecisions(db, stop.id).current_revision() + 1,
                author_user_id=user,
                category="failure",
                comment=comment,
                evidence_hash=evidence_hash(db, stop),
            )
            db.add(decision)
            db.flush()
            return decision

        # Тестовая версия сообщения изолирует выборку от решений, принятых в других сценариях.
        for stop, text in [(first, "Датчик  XP1"), (second, "датчик xp1"), (current, " Датчик XP1 ")]:
            msg = db.scalar(
                select(ControllerMessage).where(
                    ControllerMessage.shift_id == stop.shift_id,
                    ControllerMessage.time >= stop.start,
                    ControllerMessage.time < stop.end,
                )
            )
            msg.message = text
        db.flush()
        # Прежнее решение второй остановки из общего набора может быть без отпечатка.
        prior = confirm(second, "До проверки")
        prior.evidence_hash = "0" * 64
        db.flush()
        confirm(first, "Первая версия")
        latest = confirm(first, "Заменили уплотнение")
        with capture_sql() as one:
            single = ConfirmedStopHistory(db, current).read()
        confirm(second, "Заменили шланг")
        with capture_sql() as two:
            both = ConfirmedStopHistory(db, current).read()
        assert len(one) == len(two)
        assert [r.event_id for r in single] == [first.id]
        assert [r.event_id for r in both] == [second.id, first.id]
        assert both[1].revision == latest.revision and both[1].comment == "Заменили уплотнение"
        assert both[1].matched_message == "Датчик  XP1"
        assert ConfirmedStopHistory(db, first).read() == []

        # Новое свидетельство отправляет второй случай на пересмотр. Подходящий старый случай
        # всё равно должен найтись за границей первой страницы кандидатов.
        db.add(
            ControllerMessage(
                shift_id=second.shift_id,
                record_id="new-signal-review",
                time=second.start,
                message="Проверка электропитания",
            )
        )
        db.flush()
        monkeypatch.setattr(ConfirmedStopHistory, "_PAGE_SIZE", 1)
        assert [r.event_id for r in ConfirmedStopHistory(db, current).read()] == [first.id]


def test_similar_http_scope_and_empty_history(as_user, monkeypatch):
    owner = as_user("sergey")
    rows = owner.get(f"{ORG}/events?source=training-01").json()["data"]
    first = next(r["id"] for r in rows if r["record_id"] == "S01-D0")
    denied = next(r["id"] for r in rows if r["record_id"] == "S10-D2")
    reader = as_user("dmitry")
    ok = reader.get(f"{ORG}/events/{first}/similar")
    assert ok.status_code == 200 and ok.json() == []
    # Даже известный ID не открывает разбор до закрытия остановки по виртуальным часам.
    start = datetime.fromisoformat(next(r["start"] for r in rows if r["id"] == first))
    monkeypatch.setattr("app.sources.queries.source_clock", lambda db, source_id: start)
    assert reader.get(f"{ORG}/events/{first}/similar").status_code == 404
    foreign = as_user("bob").get("/api/v1/organizations/org-b/events?source=training-01").json()["data"][0]["id"]
    for identifier in (denied, foreign, "missing"):
        response = reader.get(f"{ORG}/events/{identifier}/similar")
        assert response.status_code == 404 and response.json()["error"]["code"] == "not_found"


def test_similar_limits_by_machine_time_and_event(as_user):
    """Повторы сообщений в одном случае занимают одну строку; в выдачу попадают три последних."""
    client = as_user("sergey")
    data = client.get(f"{ORG}/events?source=training-01").json()["data"]
    ids = {row["record_id"]: row["id"] for row in data}
    with session_factory()() as db:
        user = db.scalar(select(User.id).where(User.username == "sergey"))
        for code in ("S01-D0", "S03-D0", "S05-D2", "S07-D0", "S08-D2", "S09-D0", "S09-D2"):
            event = db.get(StopEvent, ids[code])
            # Записи в начале окна входят в свидетельства. Разные record_id имитируют повторяющийся сигнал.
            for seq in (1, 2):
                db.add(
                    ControllerMessage(
                        shift_id=event.shift_id,
                        record_id=f"repeat-{code}-{seq}",
                        time=event.start,
                        message="Датчик Р37",
                    )
                )
            db.flush()
            db.add(
                MasterDecision(
                    event_id=event.id,
                    author_user_id=user,
                    category="failure",
                    evidence_hash=evidence_hash(db, event),
                    revision=EventDecisions(db, event.id).current_revision() + 1,
                )
            )
        db.flush()
        current = db.get(StopEvent, ids["S09-D0"])
        assert [row.event_id for row in ConfirmedStopHistory(db, current).read()] == [
            ids["S07-D0"],
            ids["S05-D2"],
            ids["S03-D0"],
        ]

        # Другой источник того же станка получает собственную смену с тем же сигналом.
        # Более позднее окно включило бы все подготовленные случаи, если потерять фильтр источника.
        source = DataSource(organization_id=current.organization_id, slug="history-source", title="Другой поток")
        db.add(source)
        db.flush()
        start = current.end + timedelta(days=1)
        end = start + timedelta(hours=1)
        shift = Shift(
            organization_id=current.organization_id,
            source_id=source.id,
            machine_id=current.shift.machine_id,
            external_id="H01",
            product="Корпус",
            start=start,
            end=end,
            planned_seconds=3600,
            ideal_cycle_s=30,
            active_cavities=2,
            target_good=200,
        )
        db.add(shift)
        db.flush()
        stop = StopEvent(
            organization_id=shift.organization_id,
            source_id=source.id,
            shift=shift,
            state_record_id="H01-D0",
            start=start,
            end=end,
        )
        db.add_all(
            [
                stop,
                StateObservation(shift_id=shift.id, record_id="H01-D0", start=start, end=end, state="STOP"),
                ControllerMessage(shift_id=shift.id, record_id="H01-A0", time=start, message="Датчик Р37"),
            ]
        )
        db.flush()
        assert ConfirmedStopHistory(db, stop).read() == []
