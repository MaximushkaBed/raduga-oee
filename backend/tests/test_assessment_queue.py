"""Очередь оценок причины и отдельный исполнитель (ADR-0015): захват, аренда, повторы, восстановление.

API ставит оценку в очередь (202, running), а здесь вызывается настоящая операция исполнителя —
та же, что выполняет процесс `python -m app.investigations.worker`. Модель подменена только на
уровне порта (fake_model), очередь и блокировки идут через PostgreSQL.
"""

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import timedelta
from pathlib import Path
from threading import Barrier, Lock

from sqlalchemy import delete, event, select, text, update

from app.accounts.dependencies import refresh_org_context
from app.db import session as dbmod
from app.db.base import new_id
from app.db.models.investigations import CauseAssessment
from app.db.types import utcnow
from app.investigations import assessments, routes
from app.llm.port import ModelError

ORG = "/api/v1/organizations/raduga-demo"
BACKEND = Path(__file__).resolve().parents[1]


def _events(c, count):
    """Первые count остановок учебного источника, доступных мастеру."""
    data = c.get(f"{ORG}/events", params={"source": "training-01", "status": "all"}).json()["data"]
    assert len(data) >= count
    return [e["id"] for e in data[:count]]


def _enqueue(c, event_id):
    r = c.post(f"{ORG}/events/{event_id}/assessments")
    assert r.status_code == 202 and r.json()["status"] == "running", r.text
    return r.json()["assessment_id"]


def _row(assessment_id):
    with dbmod.session_factory()() as db:
        return db.get(CauseAssessment, assessment_id)


def _expire_lease(assessment_id):
    """Как будто владелец попытки упал: срок аренды прошёл, а итог не записан."""
    with dbmod.session_factory().begin() as db:
        db.execute(
            update(CauseAssessment)
            .where(CauseAssessment.id == assessment_id)
            .values(lease_until=utcnow() - timedelta(seconds=1))
        )


def _proposal(category):
    return lambda payload: {
        "status": "proposed",
        "category": category,
        "explanation": "Причина по записям смены.",
        "evidence_ids": [payload["records"][0]["record_id"]],
        "conflict": False,
    }


def test_opening_panel_reuses_finished_assessment(as_user, fake_model, assessment_worker):
    client = as_user("sergey")
    event_id = _events(client, 1)[0]
    url = f"{ORG}/events/{event_id}/assessments"
    model = fake_model(_proposal("failure"))
    first = _enqueue(client, event_id)
    assert assessment_worker() >= 1
    response = client.post(url, params={"if_missing": True})
    assert response.status_code == 200
    assert response.json()["assessment_id"] == first
    assert response.json()["status"] == "proposed"
    assert assessment_worker() == 0
    model.generate.assert_called_once()


def test_queue_reads_latest_assessments_in_one_query(as_user):
    """При совпадении времени очередь и карточка выбирают одну и ту же попытку, включая ошибку."""
    client = as_user("sergey")
    first, second = _events(client, 2)
    older_id, latest_id, other_id = sorted(new_id() for _ in range(3))
    timestamp = utcnow()
    common = dict(
        created_at=timestamp, provider="test", model="test", prompt_version="1", input_hash="test", input_record_ids=[]
    )
    rows = [
        CauseAssessment(
            **common,
            event_id=first,
            id=latest_id,
            status="error",
            error_code="invalid_output",
            error_message="Ошибка проверки",
        ),
        CauseAssessment(**common, event_id=first, id=older_id, status="insufficient_evidence"),
        CauseAssessment(**common, event_id=second, id=other_id, status="needs_clarification"),
    ]
    with dbmod.session_factory().begin() as db:
        db.add_all(rows)
    try:
        queries = []

        def record_read(_conn, _cursor, statement, _params, _context, _many):
            if "cause_assessments" in statement.lower():
                queries.append(statement.lower())

        engine = dbmod.engine()
        event.listen(engine, "before_cursor_execute", record_read)
        try:
            response = client.get(f"{ORG}/events", params={"source": "training-01", "status": "all"})
            response.raise_for_status()
        finally:
            event.remove(engine, "before_cursor_execute", record_read)
        assert len(queries) == 1
        assert "raw_output" not in queries[0] and "input_snapshot" not in queries[0]
        by_stop = {row["id"]: row["assessment"] for row in response.json()["data"]}
        for stop, expected in ((first, latest_id), (second, other_id)):
            detail = client.get(f"{ORG}/events/{stop}")
            detail.raise_for_status()
            assert by_stop[stop] == detail.json()["assessment_history"][-1]
            assert by_stop[stop]["id"] == expected
    finally:
        with dbmod.session_factory().begin() as db:
            db.execute(delete(CauseAssessment).where(CauseAssessment.id.in_([older_id, latest_id, other_id])))


def test_assessment_checks_refreshed_machine_access(as_user, monkeypatch):
    """Команда использует актуальные права и при отказе сохраняет историю остановки."""
    client = as_user("sergey")
    event_id = _events(client, 1)[0]
    path = f"{ORG}/events/{event_id}"
    before = client.get(path).json()["assessment_history"]

    def refreshed_rights(request, db, org_slug):
        return replace(refresh_org_context(request, db, org_slug), grants=[])

    monkeypatch.setattr(routes, "refresh_org_context", refreshed_rights)
    assert client.post(path + "/assessments").status_code == 404
    assert client.get(path).json()["assessment_history"] == before


def test_parallel_workers_take_each_assessment_exactly_once(as_user, fake_model, assessment_worker):
    """Три исполнителя одновременно разбирают три задания: каждое — ровно одним вызовом модели."""
    c = as_user("sergey")
    ids = [_enqueue(c, event_id) for event_id in _events(c, 3)]
    together = Barrier(3)
    seen, seen_lock = [], Lock()

    def reply(payload):
        with seen_lock:
            seen.append(payload["stop"])
        together.wait(10)  # все три вызова модели идут одновременно — у каждого своя аренда
        return _proposal("failure")(payload)

    model = fake_model(reply)
    with ThreadPoolExecutor(3) as pool:
        outcomes = list(pool.map(lambda _: assessments.process_next_assessment(), range(3)))
    assert outcomes == ["done", "done", "done"]
    assert model.generate.call_count == 3 and len({repr(s) for s in seen}) == 3
    rows = [_row(i) for i in ids]
    assert [(r.status, r.attempts, r.lease_token) for r in rows] == [("proposed", 1, None)] * 3
    assert assessment_worker() == 0  # очередь пуста


def test_model_call_holds_no_database_connection(as_user, fake_model, assessment_worker):
    """Пока модель отвечает, исполнитель не держит соединение и транзакцию PostgreSQL."""
    c = as_user("sergey")
    assessment_id = _enqueue(c, _events(c, 1)[0])
    checked_out = []

    def reply(payload):
        checked_out.append(dbmod.engine().pool.checkedout())
        with dbmod.engine().connect() as conn:
            # строка оценки не заблокирована: её можно взять под FOR UPDATE NOWAIT
            conn.execute(
                select(CauseAssessment.id).where(CauseAssessment.id == assessment_id).with_for_update(nowait=True)
            )
        return _proposal("changeover")(payload)

    fake_model(reply)
    assert assessment_worker() == 1
    assert checked_out == [0]
    assert _row(assessment_id).status == "proposed"


def test_concurrent_claim_skips_locked_assessment(as_user, fake_model, assessment_worker):
    """Задание, которое прямо сейчас выдаётся другому исполнителю, пропускается без ожидания."""
    c = as_user("sergey")
    assessment_id = _enqueue(c, _events(c, 1)[0])
    model = fake_model(_proposal("failure"))
    with dbmod.engine().connect() as holder:
        holder.execute(select(CauseAssessment).where(CauseAssessment.id == assessment_id).with_for_update())
        with dbmod.session_factory()() as db:
            db.execute(text("SET LOCAL lock_timeout = '2s'"))  # без SKIP LOCKED здесь была бы ошибка ожидания
            assert assessments.claim_assessment(db) is None
        holder.rollback()
    model.generate.assert_not_called()
    assert assessment_worker() == 1 and _row(assessment_id).status == "proposed"


def test_expired_lease_moves_to_next_worker_and_late_owner_is_ignored(as_user, fake_model, assessment_worker):
    """Упавший владелец теряет задание; второй исполнитель его выполняет, поздний ответ первого отброшен."""
    c = as_user("sergey")
    assessment_id = _enqueue(c, _events(c, 1)[0])
    with dbmod.session_factory()() as db:
        first = assessments.claim_assessment(db)
    assert first is not None and first.assessment_id == assessment_id and first.attempt == 1
    _expire_lease(assessment_id)

    fake_model(_proposal("failure"))
    assert assessment_worker() == 1  # восстановление после падения: вторая попытка у другого владельца
    after_second = _row(assessment_id)
    assert (after_second.status, after_second.category, after_second.attempts) == ("proposed", "failure", 2)

    fake_model(_proposal("material_wait"))
    assert assessments.execute_claim(first) == "lost"
    final = _row(assessment_id)
    assert (final.status, final.category, final.finished_at) == ("proposed", "failure", after_second.finished_at)


def test_late_owner_after_expiry_cannot_finish_even_if_nobody_took_over(as_user, fake_model, assessment_worker):
    """Истёкшая аренда больше не даёт права записать итог: задание остаётся в очереди для новой попытки."""
    c = as_user("sergey")
    assessment_id = _enqueue(c, _events(c, 1)[0])
    with dbmod.session_factory()() as db:
        claim = assessments.claim_assessment(db)
    _expire_lease(assessment_id)
    fake_model(_proposal("other"))
    assert assessments.execute_claim(claim) == "lost"
    row = _row(assessment_id)
    assert row.status == "running" and row.category is None
    assert assessment_worker() == 1 and _row(assessment_id).status == "proposed"


def test_crashed_attempts_are_limited(as_user, fake_model, assessment_worker):
    """После MAX_ATTEMPTS потерянных попыток оценка закрывается честной ошибкой, модель больше не вызывается."""
    c = as_user("sergey")
    event_id = _events(c, 1)[0]
    assessment_id = _enqueue(c, event_id)
    for attempt in range(1, assessments.MAX_ATTEMPTS + 1):
        with dbmod.session_factory()() as db:
            claim = assessments.claim_assessment(db)
        assert claim.attempt == attempt
        _expire_lease(assessment_id)  # исполнитель упал во время вызова модели
    model = fake_model(_proposal("failure"))
    assert assessment_worker() == 0
    model.generate.assert_not_called()
    row = _row(assessment_id)
    assert (row.status, row.error_code, row.attempts) == ("error", "interrupted", assessments.MAX_ATTEMPTS)
    shown = c.get(f"{ORG}/events/{event_id}").json()["assessment"]
    assert shown["status"] == "error" and shown["error"]["code"] == "interrupted"
    # после честной ошибки мастер может запросить новый анализ
    assert _enqueue(c, event_id) != assessment_id


def test_transient_provider_error_is_retried_with_delay_and_limit(as_user, fake_model, assessment_worker):
    """Временный отказ провайдера возвращает задание в очередь с выдержкой; повторов не больше MAX_ATTEMPTS."""
    c = as_user("sergey")
    assessment_id = _enqueue(c, _events(c, 1)[0])

    def busy(_payload):
        raise ModelError("rate_limited", "Превышен лимит запросов к модели.")

    model = fake_model(busy)
    for attempt in range(1, assessments.MAX_ATTEMPTS):
        assert assessment_worker() == 1  # одна попытка, затем выдержка: задание ещё не готово
        row = _row(assessment_id)
        assert (row.status, row.attempts, row.lease_token) == ("running", attempt, None)
        assert row.lease_until > utcnow()
        _expire_lease(assessment_id)  # выдержка прошла
    assert assessment_worker() == 1
    row = _row(assessment_id)
    assert (row.status, row.error_code, row.attempts) == ("error", "rate_limited", assessments.MAX_ATTEMPTS)
    assert model.generate.call_count == assessments.MAX_ATTEMPTS


def test_final_model_error_is_not_retried(as_user, fake_model, assessment_worker):
    """Наблюдатель может запросить анализ. Неверный ответ модели даёт одну попытку и итог error."""
    c = as_user("viewer")
    assessment_id = _enqueue(c, _events(c, 1)[0])
    model = fake_model(
        {"status": "proposed", "category": "failure", "explanation": "x", "evidence_ids": ["нет"], "conflict": False}
    )
    assert assessment_worker() == 1
    row = _row(assessment_id)
    assert (row.status, row.error_code, row.attempts) == ("error", "invalid_output", 1)
    model.generate.assert_called_once()


def test_worker_process_entry_point_runs_queue(as_user, assessment_worker):
    """Отдельный процесс `python -m app.investigations.worker --once` берёт задание из той же БД."""
    c = as_user("sergey")
    event_id = _events(c, 1)[0]
    assessment_id = _enqueue(c, event_id)
    env = dict(os.environ, AI_PROVIDER="disabled", ASSESSMENT_POLL_SECONDS="0.1")
    done = subprocess.run(
        [sys.executable, "-m", "app.investigations.worker", "--once"],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert done.returncode == 0, done.stdout + done.stderr
    row = _row(assessment_id)
    assert (row.status, row.error_code, row.attempts) == ("error", "not_configured", 1)
    assert '"event": "assessment.attempt"' in done.stdout


def test_incomplete_saved_snapshot_does_not_block_next_job(as_user, fake_model, assessment_worker):
    client = as_user("sergey")
    first, second = _events(client, 2)
    invalid, valid = _enqueue(client, first), _enqueue(client, second)
    with dbmod.session_factory().begin() as db:
        db.get(CauseAssessment, invalid).input_snapshot = {"stop": {}}
    model = fake_model(_proposal("failure"))

    assert assessment_worker() == 2
    rejected = _row(invalid)
    assert (rejected.status, rejected.error_code, rejected.attempts, rejected.lease_token) == (
        "error",
        "invalid_snapshot",
        1,
        None,
    )
    assert _row(valid).status == "proposed"
    model.generate.assert_called_once()


def test_worker_rejects_unavailable_prompt_before_model_call(as_user, fake_model, assessment_worker, monkeypatch):
    """После обновления воркера старое задание сохраняет версию промпта и честный итог выполнения."""
    client = as_user("sergey")
    job = _enqueue(client, _events(client, 1)[0])
    requested_version = _row(job).prompt_version
    monkeypatch.setattr(assessments.ai, "PROMPT_VERSION", "new-worker-version")
    model = fake_model(_proposal("failure"))
    assert assessment_worker() == 1
    result = _row(job)
    assert (result.status, result.error_code, result.prompt_version) == (
        "error",
        "prompt_version_unavailable",
        requested_version,
    )
    model.generate.assert_not_called()
