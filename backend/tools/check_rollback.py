"""Репетиция миграции на отдельной пустой PostgreSQL с учебными сменами S01–S10."""

import hashlib
import os

import psycopg
from alembic import command
from alembic.config import Config
from compare_restore import fingerprint
from preflight import counts
from sqlalchemy import inspect, select
from sqlalchemy.exc import IntegrityError

from app.core.config import BACKEND_DIR
from app.db import session as db
from app.db.base import new_id
from app.db.models.accounts import Organization, User
from app.db.models.demo import DemoSession
from app.db.models.shifts import Shift
from app.db.types import utcnow
from app.demo.seed import import_fixtures, seed_demo
from app.demo.tours import datasets, workspace
from app.demo.tours.cleanup import purge_expired
from app.simulation.emulator import create_run


def expect_rejected(conn, statement, code):
    """Проверить SQLSTATE отказа с учётом ограничений, отложенных до COMMIT."""
    try:
        with conn.transaction():
            conn.execute(statement)
    except psycopg.IntegrityError as exc:
        assert exc.sqlstate == code, exc.sqlstate
    else:
        raise AssertionError("Ограничение должно было отклонить запись")


def check_tour_rollback(cfg, conn):
    """Сохранить владельца при отказе отката, затем штатно очистить истёкшую копию."""
    sid = new_id()
    with db.session_factory().begin() as session:
        org, source, member = workspace.provision(session, sid, "Учебный мастер", datasets.S01)
        session.add(
            DemoSession(
                id=sid,
                owner_hash=hashlib.sha256(sid.encode()).hexdigest(),
                workspace_id=org,
                source_id=source,
                membership_id=member,
                dataset_version=datasets.S01.version,
                expires_at=utcnow(),
            )
        )
    revision = conn.execute("SELECT version_num FROM alembic_version").fetchone()
    try:
        command.downgrade(cfg, "0d4ac3f492d9")
    except RuntimeError as exc:
        assert "учебные сессии" in str(exc)
    else:
        raise AssertionError("Откат потерял сведения о владельце копии")
    assert conn.execute("SELECT version_num FROM alembic_version").fetchone() == revision
    with db.session_factory().begin() as session:
        assert purge_expired(session) == [sid]


def check_proposal_rollback(cfg, conn):
    """Заполненная таблица предложений останавливает откат до потери пользовательской записи."""
    previous_head = conn.execute("SELECT version_num FROM alembic_version").fetchone()
    conn.execute("""INSERT INTO human_proposals (id,event_id,author_user_id,category,evidence,created_at)
                    SELECT 'proposal-drill',event_id,author_user_id,'other','[]',now()
                    FROM master_decisions WHERE id='after-upgrade'""")
    try:
        command.downgrade(cfg, "1e68b291a57c")
    except RuntimeError as exc:
        assert "human_proposals" in str(exc)
    else:
        raise AssertionError("Откат удалил предложение сотрудника")
    assert conn.execute("SELECT category FROM human_proposals WHERE id='proposal-drill'").fetchone() == ("other",)
    assert conn.execute("SELECT version_num FROM alembic_version").fetchone() == previous_head
    conn.execute("DELETE FROM human_proposals WHERE id='proposal-drill'")


def check_simulation_streak_rollback(cfg, conn):
    """У прежнего релиза сохраняется прогон целиком, повторное обновление начинает серию с нуля."""
    with db.session_factory()() as session:
        org = session.scalar(select(Organization).where(Organization.slug == "raduga-demo"))
        template = session.scalar(select(Shift).where(Shift.organization_id == org.id, Shift.external_id == "S01"))
        user = session.scalar(select(User).where(User.username == "sergey"))
        run = create_run(session, org, template, 1, user.id)
        run.consecutive_tick_failures = 2
        session.commit()
        run_id = run.id
    snapshot = "SELECT to_jsonb(r) FROM simulation_runs r WHERE id = %s"
    expected = conn.execute(snapshot, (run_id,)).fetchone()[0]
    assert expected.pop("consecutive_tick_failures") == 2
    command.downgrade(cfg, "40c81331c386")
    assert conn.execute(snapshot, (run_id,)).fetchone() == (expected,)
    return run_id, expected


def check_assessment_queue_rollback(cfg, conn):
    """Откат очереди сохраняет результат разбора и отказывается потерять ожидающее задание."""
    older, queued = "8d41ad0b62ce", "40c81331c386"
    legacy = conn.execute("SELECT status, error_code FROM cause_assessments WHERE id='elsewhere'").fetchone()
    assert legacy == ("error", "interrupted")
    conn.execute("""INSERT INTO cause_assessments
        (id,event_id,status,evidence_ids,provider,model,prompt_version,input_hash,input_record_ids,input_snapshot,created_at)
        SELECT 'queue-drill',event_id,'running','[]',provider,model,prompt_version,input_hash,'[]',
               '{"stop":{},"records":[]}',now() FROM cause_assessments WHERE id='elsewhere'""")
    try:
        command.downgrade(cfg, older)
    except RuntimeError as exc:
        assert "завершения очереди" in str(exc)
    else:
        raise AssertionError("Миграция удалила ожидающую оценку")
    assert conn.execute("SELECT version_num FROM alembic_version").fetchone() == (queued,)
    assert (
        conn.execute("SELECT input_snapshot FROM cause_assessments WHERE id='queue-drill'").fetchone()[0]["records"]
        == []
    )
    conn.execute(
        "UPDATE cause_assessments SET status='error', error_code='not_configured', finished_at=now() WHERE id='queue-drill'"
    )
    command.downgrade(cfg, older)
    command.upgrade(cfg, queued)
    assert conn.execute("SELECT status,error_code FROM cause_assessments WHERE id='queue-drill'").fetchone() == (
        "error",
        "not_configured",
    )


def check_forecast_evaluation_rollback(cfg, conn, run_id):
    """Прежняя отсрочка переживает обновление и откат, новая версия защищена от потери."""
    previous = "2c7e7aa60242"
    command.downgrade(cfg, previous)
    conn.execute(
        """INSERT INTO forecasts
        (id,organization_id,run_id,issued_at,cutoff,target_shift,target_start,target_end,target_good,
         model_version,predicted_good,range_low,range_high,n_observations,basis,created_at)
        SELECT 'forecast-drill',organization_id,id,now(),now(),'D04',now(),now()+interval '1 hour',100,
               'fixture',90,85,95,3,'{}',now() FROM simulation_runs WHERE id=%s""",
        (run_id,),
    )
    conn.execute("""INSERT INTO forecast_evaluations(id,forecast_id,status,reason,evaluated_at)
                    VALUES ('eval-drill','forecast-drill','deferred','quality_missing',now())""")
    legacy = "SELECT to_jsonb(e) FROM forecast_evaluations e WHERE id='eval-drill'"
    original = conn.execute(legacy).fetchone()[0]
    command.upgrade(cfg, "head")
    assert conn.execute(legacy).fetchone()[0] == {
        **original,
        "revision": 1,
        "actual_shift_id": None,
        "actual_revision": None,
    }
    command.downgrade(cfg, previous)
    assert conn.execute(legacy).fetchone()[0] == original
    command.upgrade(cfg, "head")
    head = conn.execute("SELECT version_num FROM alembic_version").fetchone()
    conn.execute("""INSERT INTO forecast_evaluations
        (id,forecast_id,revision,actual_shift_id,actual_revision,status,actual_good,abs_error,in_range,evaluated_at)
        SELECT 'eval-drill-2','forecast-drill',2,id,telemetry_revision,'evaluated',95,5,true,now()
        FROM shifts WHERE external_id='S01' ORDER BY id LIMIT 1""")
    try:
        command.downgrade(cfg, previous)
    except RuntimeError as exc:
        assert "версии оценок" in str(exc)
    else:
        raise AssertionError("Откат удалил версию оценки")
    assert conn.execute("SELECT version_num FROM alembic_version").fetchone() == head
    assert conn.execute("SELECT count(*) FROM forecast_evaluations WHERE forecast_id='forecast-drill'").fetchone() == (
        2,
    )


def main():
    """Пройти ошибочное обновление, восстановление связи, откат и повторный выпуск."""
    dsn = os.environ["RADUGA_AUDIT_DATABASE_URL"]
    if not dsn.startswith("postgresql://"):
        raise SystemExit("Нужен DSN вида postgresql:// для пустой базы учения")
    url = dsn.replace("postgresql://", "postgresql+psycopg://", 1)
    os.environ["DATABASE_URL"] = url
    db.configure(url)
    if inspect(db.engine()).get_table_names():
        raise SystemExit("Для учения нужна пустая база")
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "migrations"))
    base, target = "603fc663d4e7", "da71c08b4f21"
    # Приложение записывает данные в свою версию схемы. Старую схему для учения получаем откатом.
    command.upgrade(cfg, "head")
    seed_demo("local-db-schema-drill")
    import_fixtures()
    with psycopg.connect(dsn, autocommit=True) as conn:
        archive_query = "SELECT id, sha256, content_bytes FROM source_files ORDER BY id"
        original_files = conn.execute(archive_query).fetchall()
        assert len(original_files) == 14
        assert all(hashlib.sha256(content).hexdigest() == digest for _, digest, content in original_files)
        check_tour_rollback(cfg, conn)
        command.downgrade(cfg, base)
        conn.execute("INSERT INTO organizations(id,slug,title) VALUES('test-org','second','Учебная организация')")
        change = "UPDATE shifts SET organization_id='test-org' WHERE external_id='S01'"
        conn.execute(change)
        assert counts(conn)["shifts -> machines"] == 1
        before_failure = fingerprint(conn)
        try:
            command.upgrade(cfg, target)
        except IntegrityError as exc:
            assert exc.orig.sqlstate == "23503"
        else:
            raise AssertionError("Нарушенная связь должна остановить миграцию")
        assert conn.execute("SELECT version_num FROM alembic_version").fetchone()[0] == base
        assert not conn.execute("SELECT 1 FROM pg_constraint WHERE conname='fk_shifts_machines_scope'").fetchall()
        assert not conn.execute("SELECT 1 FROM pg_constraint WHERE conname='uq_areas_organization_id_id'").fetchall()
        assert before_failure == fingerprint(conn)
        # Источник истины для исправления известен именно в специально подготовленном примере.
        conn.execute("""UPDATE shifts s SET organization_id=m.organization_id FROM machines m
                        WHERE s.machine_id=m.id AND s.external_id='S01'""")
        assert not any(counts(conn).values())
        original = fingerprint(conn)
        command.upgrade(cfg, target)
        assert fingerprint(conn) == original
        expect_rejected(conn, change, "23503")
        expect_rejected(conn, "UPDATE cycles SET duration_s='NaN' WHERE cycle_no=1", "23514")
        expect_rejected(conn, "UPDATE quality_summaries SET rejected=produced+1", "23514")
        conn.execute("""INSERT INTO master_decisions(id,event_id,revision,category,author_user_id,created_at,evidence_hash)
                        SELECT 'after-upgrade',e.id,1,'other',u.id,now(),repeat('a',64)
                        FROM stop_events e CROSS JOIN users u WHERE e.state_record_id='S01-D0' AND u.username='sergey'""")
        assert conn.execute("SELECT count(*) FROM master_decisions WHERE id='after-upgrade'").fetchone() == (1,)
        conn.execute("""INSERT INTO cause_assessments
                        (id,event_id,status,evidence_ids,provider,model,prompt_version,input_hash,input_record_ids,created_at)
                        SELECT 'elsewhere',id,'running','[]','fixture','fixture','v1',repeat('b',64),'[]',now()
                        FROM stop_events WHERE id <> (SELECT event_id FROM master_decisions WHERE id='after-upgrade')
                        ORDER BY id LIMIT 1""")
        assert conn.execute("SELECT count(*) FROM cause_assessments WHERE id='elsewhere'").fetchone() == (1,)
        expect_rejected(
            conn, "UPDATE master_decisions SET based_on_assessment_id='elsewhere' WHERE id='after-upgrade'", "23503"
        )
        # Отложенный внешний ключ проверяется при завершении транзакции импорта.
        expect_rejected(
            conn,
            """UPDATE stop_events SET state_record_id='missing-in-fixture'
               WHERE id=(SELECT event_id FROM master_decisions WHERE id='after-upgrade')""",
            "23503",
        )
        with_new_decision = fingerprint(conn)
        command.downgrade(cfg, base)
        assert conn.execute("SELECT version_num FROM alembic_version").fetchone()[0] == base
        assert with_new_decision == fingerprint(conn)
        command.upgrade(cfg, target)
        assert conn.execute("SELECT version_num FROM alembic_version").fetchone()[0] == target
        assert with_new_decision == fingerprint(conn)
        assert conn.execute("SELECT count(*) FROM cycles").fetchone() == (8081,)
        command.upgrade(cfg, "head")
        assert conn.execute(archive_query).fetchall() == original_files
        assert conn.execute("SELECT count(*) FROM master_decisions WHERE id='after-upgrade'").fetchone() == (1,)
        check_proposal_rollback(cfg, conn)
        run_id, old_run = check_simulation_streak_rollback(cfg, conn)
        check_assessment_queue_rollback(cfg, conn)
        command.upgrade(cfg, "head")
        assert conn.execute("SELECT to_jsonb(r) FROM simulation_runs r WHERE id=%s", (run_id,)).fetchone() == (
            {**old_run, "consecutive_tick_failures": 0},
        )
        check_forecast_evaluation_rollback(cfg, conn, run_id)
        print("Сохранены исходные байты 14 файлов, 8 081 цикл и решение после обновления.")


if __name__ == "__main__":
    main()
