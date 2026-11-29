"""Регрессия конкурентного commit импорта (ТЗ production.md, «Конкурентный commit импорта»).

Конкурентные сценарии идут настоящими транзакциями PostgreSQL в отдельных соединениях и потоках:
первый commit останавливается внутри ingestion.analyze, то есть уже под блокировкой источника, но до
сверки с принятыми фактами — то самое окно, где на main оба commit читали «720 новых» и второй падал
с SQLSTATE 23505. Второй commit запускается только после того, как pg_blocking_pids подтвердил, что
он ждёт строку data_sources, удерживаемую первым. Никаких «подождать полсекунды и надеяться».

На SQLite (тестовый путь по умолчанию) конкурентные сценарии пропускаются: SQLite игнорирует
FOR UPDATE и сериализует запись блокировкой всего файла. Проверки области станков через API и
устаревшей identity map выполняются на обоих диалектах.
"""

import json
import os
import threading
import time
import uuid
from pathlib import Path

import pytest
from sqlalchemy import func, select, text

from app.accounts.auth import hash_password
from app.db import session as dbmod
from app.db.models.accounts import Membership, Organization, RoleAssignment, User
from app.db.models.equipment import Area, Machine
from app.db.models.shifts import Cycle, QualitySummary, Shift
from app.db.models.sources import DataSource, ImportBatch, RawRecord
from app.sources import ingestion, parser

FIX = Path(__file__).resolve().parents[2] / "spec" / "data" / "participant"
POSTGRES = os.environ["DATABASE_URL"].startswith("postgresql")
only_postgres = pytest.mark.skipif(not POSTGRES, reason="строчные блокировки проверяются только на PostgreSQL")
# Верхняя граница ожиданий: при регрессии тест падает с понятной ошибкой, а не висит.
WAIT_SECONDS = 30


def _s01() -> list[tuple[str, bytes]]:
    return [(p.name, p.read_bytes()) for p in sorted((FIX / "basic" / "S01").glob("*.csv"))]


def _s01_conflicting() -> list[tuple[str, bytes]]:
    """S01, где у цикла 1 иной выпуск (тот же ключ — другое содержимое), а итог ОТК согласован с циклами."""
    files = dict(_s01())
    files["cycles.csv"] = files["cycles.csv"].replace(b"08:00:30+05:00,30,2", b"08:00:30+05:00,30,1")
    files["quality.csv"] = files["quality.csv"].replace(b"1440,72", b"1439,72")
    return sorted(files.items())


def _s01_with_s02() -> list[tuple[str, bytes]]:
    """S01 станка TPA-01 плюс полная новая смена S02 станка TPA-02 в тех же семи файлах."""
    out = []
    for name, data in _s01():
        extra = [
            line
            for line in (FIX / "advanced" / name).read_text(encoding="utf-8-sig").splitlines()[1:]
            if line.startswith("TPA-02,S02,")
        ]
        out.append((name, data.rstrip(b"\r\n") + b"\n" + "\n".join(extra).encode("utf-8") + b"\n"))
    return out


@pytest.fixture(scope="module")
def races():
    """Отдельная организация со станками TPA-01/TPA-02: сценарии не меняют данные демо-организации.

    full — импорт на всю организацию, scoped — импорт только для TPA-02.
    """
    suffix = uuid.uuid4().hex[:8]
    with dbmod.session_factory()() as s:
        org = Organization(slug=f"races-{suffix}", title="Гонки импорта")
        s.add(org)
        s.flush()
        area = Area(organization_id=org.id, slug="plastics", title="Пластмассы")
        s.add(area)
        s.flush()
        for machine in ("TPA-01", "TPA-02"):
            s.add(Machine(organization_id=org.id, area_id=area.id, external_id=machine, title=machine))
        users = {}
        for name, scope_type, scope_ids in (("full", "organization", []), ("scoped", "machine", ["TPA-02"])):
            user = User(
                username=f"races-{name}-{suffix}",
                display_name=name,
                password_hash=hash_password(os.environ["DEMO_PASSWORD"]),
            )
            s.add(user)
            s.flush()
            membership = Membership(user_id=user.id, organization_id=org.id)
            s.add(membership)
            s.flush()
            s.add(
                RoleAssignment(membership_id=membership.id, role="master", scope_type=scope_type, scope_ids=scope_ids)
            )
            users[name] = user.username
        s.commit()
        return {"org_id": org.id, "slug": org.slug, "users": users}


def _new_source(org_id: str) -> tuple[str, str]:
    with dbmod.session_factory()() as s:
        source = DataSource(organization_id=org_id, slug=f"src-{uuid.uuid4().hex[:8]}", title="Гонка", kind="import")
        s.add(source)
        s.commit()
        return source.id, source.slug


def _preview(org_id: str, source_id: str, files) -> str:
    with dbmod.session_factory()() as s:
        org, source = s.get(Organization, org_id), s.get(DataSource, source_id)
        batch = ingestion.create_preview(s, org, source, files, None)
        assert batch.report["can_commit"], batch.report["errors"][:5]
        return batch.id


def _facts(source_id: str) -> dict:
    """Что в итоге принято в источнике: число и сумма циклов, итог ОТК, исходные строки по пакетам."""
    with dbmod.session_factory()() as s:
        cycles = select(func.count(), func.sum(Cycle.produced)).join(Shift).where(Shift.source_id == source_id)
        count, produced = s.execute(cycles).one()
        quality = s.scalars(select(QualitySummary.produced).join(Shift).where(Shift.source_id == source_id))
        raw = s.execute(
            select(RawRecord.batch_id, func.count())
            .where(RawRecord.source_id == source_id)
            .group_by(RawRecord.batch_id)
        )
        return {"cycles": count, "produced": produced, "quality": sorted(quality), "raw": dict(raw.all())}


def _status(batch_id: str) -> str:
    with dbmod.session_factory()() as s:
        return s.scalar(select(ImportBatch.status).where(ImportBatch.id == batch_id))


class Hold:
    """Останавливает поток с заданным именем внутри ingestion.analyze — уже под блокировкой источника."""

    def __init__(self, monkeypatch, thread_name: str):
        self.thread_name = thread_name
        self.entered = threading.Event()
        self.release = threading.Event()
        original = ingestion.analyze

        def analyze(*args, **kwargs):
            if threading.current_thread().name == self.thread_name:
                self.entered.set()
                assert self.release.wait(WAIT_SECONDS), "удержание не снято"
            return original(*args, **kwargs)

        monkeypatch.setattr(ingestion, "analyze", analyze)


class Commit(threading.Thread):
    """commit_import в собственной сессии и соединении PostgreSQL; результат или исключение — в полях."""

    def __init__(self, name: str, org_id: str, batch_id: str, *, preload: bool = True):
        super().__init__(name=name, daemon=True)
        self.org_id, self.batch_id, self.preload = org_id, batch_id, preload
        self.pid: int | None = None
        self.connected = threading.Event()
        self.result: ingestion.CommitResult | None = None
        self.error: BaseException | None = None

    def run(self):
        try:
            with dbmod.session_factory()() as s:
                # Сессия держит одно соединение до конца транзакции: pid — тот, кто будет ждать блокировку.
                self.pid = s.execute(text("select pg_backend_pid()")).scalar_one()
                s.execute(text(f"set local lock_timeout = '{WAIT_SECONDS}s'"))
                org = s.get(Organization, self.org_id)
                if self.preload:
                    # Как прежний обработчик API: пакет попадает в identity map до захвата блокировки.
                    s.get(ImportBatch, self.batch_id)
                self.connected.set()
                self.result = ingestion.commit_import(s, org, self.batch_id)
        except BaseException as exc:  # noqa: BLE001 — исключение проверяет сам тест
            self.error = exc
        finally:
            self.connected.set()

    def outcome(self) -> ingestion.CommitResult:
        self.join(WAIT_SECONDS)
        assert not self.is_alive(), f"{self.name} не завершился"
        if self.error is not None:
            raise self.error
        return self.result


def _wait_blocked_on_source(waiter: Commit, holder: Commit) -> None:
    """Ждёт, пока waiter встанет в очередь за holder именно на SELECT … FOR UPDATE строки data_sources."""
    assert waiter.connected.wait(WAIT_SECONDS) and waiter.pid and holder.pid
    deadline = time.monotonic() + WAIT_SECONDS
    with dbmod.engine().connect() as conn:
        while time.monotonic() < deadline:
            blockers, query = conn.execute(
                text("select pg_blocking_pids(:pid), query from pg_stat_activity where pid = :pid"),
                {"pid": waiter.pid},
            ).one()
            if holder.pid in blockers:
                assert "data_sources" in query and "FOR UPDATE" in query, query
                return
            conn.rollback()
            time.sleep(0.01)
    raise AssertionError(f"{waiter.name} не ждёт блокировку источника; ошибка потока: {waiter.error!r}")


def _race(monkeypatch, org_id: str, first_batch: str, second_batch: str):
    """Первый commit удерживается под блокировкой, второй доказанно ждёт её, затем первый отпускается."""
    hold = Hold(monkeypatch, "holder")
    holder = Commit("holder", org_id, first_batch)
    waiter = Commit("waiter", org_id, second_batch)
    holder.start()
    try:
        assert hold.entered.wait(WAIT_SECONDS), f"holder не дошёл до сверки: {holder.error!r}"
        waiter.start()
        _wait_blocked_on_source(waiter, holder)
        assert waiter.is_alive()
    finally:
        hold.release.set()
    return holder, waiter


@only_postgres
def test_same_batch_twice_returns_first_report(races, monkeypatch):
    """Двойное «Принять»: второй вызов с устаревшим пакетом в identity map возвращает отчёт первого."""
    source_id, _ = _new_source(races["org_id"])
    batch_id = _preview(races["org_id"], source_id, _s01())
    holder, waiter = _race(monkeypatch, races["org_id"], batch_id, batch_id)

    first, again = holder.outcome(), waiter.outcome()
    assert (first.replayed, again.replayed) == (False, True)
    assert first.report["counts"]["cycles"]["new"] == 720
    assert again.report == first.report  # те же 720 новых, а не «0 новых» и не 23505
    assert again.batch.status == "committed"
    facts = _facts(source_id)
    assert (facts["cycles"], facts["produced"], facts["quality"]) == (720, 1440, [1440])
    assert set(facts["raw"]) == {batch_id}
    # Хеши в отчёте commit — от загруженных байтов, как в манифесте preview, а не от перекодированного текста.
    with dbmod.session_factory()() as s:
        manifest = {f.filename: f.sha256 for f in s.get(ImportBatch, batch_id).files}
    assert {f["filename"]: f["sha256"] for f in first.report["files"]} == manifest


@only_postgres
def test_other_batch_with_same_facts_gets_own_report(races, monkeypatch):
    """Два предпросмотра показали «720 новых»; окончательные счётчики определяет транзакция commit."""
    source_id, _ = _new_source(races["org_id"])
    first_id = _preview(races["org_id"], source_id, _s01())
    second_id = _preview(races["org_id"], source_id, _s01())
    holder, waiter = _race(monkeypatch, races["org_id"], first_id, second_id)

    first, second = holder.outcome(), waiter.outcome()
    assert first.report["counts"]["cycles"] == {"rows": 720, "new": 720, "duplicate": 0, "conflict": 0}
    assert second.report["counts"]["cycles"] == {"rows": 720, "new": 0, "duplicate": 720, "conflict": 0}
    assert (first.replayed, second.replayed, second.report["new_records"]) == (False, False, 0)
    assert _status(first_id) == _status(second_id) == "committed"
    facts = _facts(source_id)
    assert (facts["cycles"], facts["produced"], facts["quality"]) == (720, 1440, [1440])
    assert set(facts["raw"]) == {first_id}

    # Повтор второго пакета — его собственный сохранённый отчёт (0 новых), а не отчёт первого.
    with dbmod.session_factory()() as s:
        replay = ingestion.commit_import(s, s.get(Organization, races["org_id"]), second_id)
    assert replay.replayed and replay.report == second.report


@only_postgres
def test_conflicting_batch_is_rejected_without_partial_writes(races, monkeypatch):
    """Тот же ключ цикла с иным выпуском после конкурентного commit — отказ с координатами, без записи."""
    source_id, _ = _new_source(races["org_id"])
    first_id = _preview(races["org_id"], source_id, _s01())
    second_id = _preview(races["org_id"], source_id, _s01_conflicting())
    holder, waiter = _race(monkeypatch, races["org_id"], first_id, second_id)

    assert holder.outcome().report["counts"]["cycles"]["new"] == 720
    with pytest.raises(ingestion.ImportError_) as rejected:
        waiter.outcome()
    errors = json.loads(str(rejected.value))["errors"]
    assert {"filename": "cycles.csv", "row": 2, "field": None, "code": "conflict_existing_key"} in errors
    assert {"filename": "quality.csv", "row": 2, "field": None, "code": "conflict_existing_key"} in errors
    assert _status(second_id) == "preview"
    facts = _facts(source_id)
    assert (facts["cycles"], facts["produced"], facts["quality"]) == (720, 1440, [1440])
    assert set(facts["raw"]) == {first_id}


@only_postgres
def test_other_source_is_not_blocked(races, monkeypatch):
    """Импорт другого источника блокирует свою строку data_source и завершается, пока первый удержан."""
    org_id = races["org_id"]
    first_source, _ = _new_source(org_id)
    other_source, _ = _new_source(org_id)
    first_id = _preview(org_id, first_source, _s01())
    other_id = _preview(org_id, other_source, _s01())
    hold = Hold(monkeypatch, "holder")
    holder = Commit("holder", org_id, first_id)
    holder.start()
    try:
        assert hold.entered.wait(WAIT_SECONDS), f"holder не дошёл до сверки: {holder.error!r}"
        other = Commit("other", org_id, other_id)
        other.start()
        assert other.outcome().report["counts"]["cycles"]["new"] == 720
        assert holder.is_alive()  # первый всё ещё держит свой источник
        assert _status(first_id) == "preview"
    finally:
        hold.release.set()
    assert holder.outcome().report["counts"]["cycles"]["new"] == 720
    assert _facts(first_source)["cycles"] == _facts(other_source)["cycles"] == 720


def test_stale_batch_in_identity_map_is_replayed(races):
    """Пакет загружен сессией до чужого commit: повтор перечитывает его и не пишет факты второй раз."""
    source_id, _ = _new_source(races["org_id"])
    batch_id = _preview(races["org_id"], source_id, _s01())
    with dbmod.session_factory()() as stale_session:
        stale = stale_session.get(ImportBatch, batch_id)
        assert stale.status == "preview"
        with dbmod.session_factory()() as other:
            first = ingestion.commit_import(other, other.get(Organization, races["org_id"]), batch_id)
        org = stale_session.get(Organization, races["org_id"])
        source = stale_session.get(DataSource, source_id)
        report = ingestion.commit_batch(stale_session, org, source, stale)
        assert stale.status == "committed"  # тот же объект identity map обновлён после захвата
    assert report == first.report and report["counts"]["cycles"]["new"] == 720
    assert _facts(source_id)["cycles"] == 720


def test_scope_covers_every_row_and_replays(races, as_user, monkeypatch):
    """Область импорта проверяется по станкам всех строк, включая совпадающие, и до выдачи повтора."""
    org_url = f"/api/v1/organizations/{races['slug']}"
    source_id, source_slug = _new_source(races["org_id"])
    accepted_id = _preview(races["org_id"], source_id, _s01())
    with dbmod.session_factory()() as s:
        ingestion.commit_import(s, s.get(Organization, races["org_id"]), accepted_id)
    # Новые строки только TPA-02 (в области), строки TPA-01 — повторы уже принятых (вне области).
    mixed_id = _preview(races["org_id"], source_id, _s01_with_s02())

    scoped = as_user(races["users"]["scoped"])
    preview = scoped.post(
        f"{org_url}/imports/preview",
        data={"source": source_slug},
        files=[("files", (name, data, "text/csv")) for name, data in _s01_with_s02()],
    )
    assert preview.status_code == 200
    report = preview.json()["report"]
    assert not report["can_commit"]
    scope_errors = [e for e in report["errors"] if e["code"] == "machine_outside_scope"]
    assert scope_errors == [{"filename": None, "row": None, "field": "machine_id", "code": "machine_outside_scope"}]
    assert scoped.post(f"{org_url}/imports/{mixed_id}/commit").status_code == 403
    assert _status(mixed_id) == "preview"
    # При смене набора схем чужая историческая квитанция остаётся закрытой.
    with monkeypatch.context() as newer_rules:
        newer_rules.setattr(parser, "PARSER_VERSION", "future-rules")
        newer_rules.setattr(parser, "SCHEMAS", {})
        assert scoped.post(f"{org_url}/imports/{mixed_id}/commit").status_code == 403
        replay = scoped.post(f"{org_url}/imports/{accepted_id}/commit")
        assert replay.status_code == 403 and "report" not in replay.json()

    full = as_user(races["users"]["full"])
    committed = full.post(f"{org_url}/imports/{mixed_id}/commit")
    assert committed.status_code == 200, committed.text
    body = committed.json()
    assert body["status"] == "committed" and body["replayed"] is False
    assert body["report"]["counts"]["cycles"] == {"rows": 1618, "new": 898, "duplicate": 720, "conflict": 0}
    again = full.post(f"{org_url}/imports/{mixed_id}/commit").json()
    assert again["replayed"] is True and again["report"] == body["report"]
    assert _facts(source_id)["cycles"] == 720 + 898

    # Неизвестный пакет и пакет другой организации неразличимы: одинаковый 404.
    with dbmod.session_factory()() as s:
        foreign = s.scalar(select(ImportBatch.id).join(Organization).where(Organization.slug == "org-b").limit(1))
    missing = full.post(f"{org_url}/imports/{uuid.uuid4()}/commit")
    other_org = full.post(f"{org_url}/imports/{foreign}/commit")
    assert missing.status_code == other_org.status_code == 404

    def without_request_id(response):
        # request_id уникален для каждого запроса и о существовании пакета ничего не говорит.
        return {k: v for k, v in response.json().items() if k != "request_id"}

    assert without_request_id(missing) == without_request_id(other_org)


@pytest.mark.skipif(POSTGRES, reason="Локальная SQLite сериализует писателей до чтения статуса")
def test_local_sqlite_replays_concurrent_commit(races):
    from concurrent.futures import ThreadPoolExecutor

    source, _ = _new_source(races["org_id"])
    batch = _preview(races["org_id"], source, _s01())
    ready = threading.Barrier(2, timeout=WAIT_SECONDS)

    def accept():
        with dbmod.session_factory()() as session:
            org = session.get(Organization, races["org_id"])
            stale_batch = session.get(ImportBatch, batch)
            assert stale_batch.status == "preview"
            ready.wait()
            return ingestion.commit_import(session, org, batch)

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = [future.result(timeout=WAIT_SECONDS) for future in [pool.submit(accept), pool.submit(accept)]]
    assert first.report == second.report
    assert {first.replayed, second.replayed} == {False, True}
    assert _facts(source)["cycles"] == 720
