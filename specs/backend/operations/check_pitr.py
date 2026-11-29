"""Проверка именованной точки восстановления в двух временных каталогах PostgreSQL."""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def run(*args):
    # Наследуем PATH для бинарников; подключения из рабочей оболочки не используются.
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    result = subprocess.run(args, text=True, capture_output=True, env=env, timeout=120)
    if result.returncode:
        raise RuntimeError(f"{args[0]}: {result.stderr or result.stdout}")
    return result.stdout.strip()


@contextmanager
def cluster(pg, data, sock, archive_mode):
    run(pg / "pg_ctl", "-D", data, "-l", sock / "postgres.log", "-o",
        f"-c listen_addresses= -p 5432 -k {sock} -c archive_mode={archive_mode}", "-w", "start")
    try:
        yield
    finally:
        run(pg / "pg_ctl", "-D", data, "-m", "fast", "-w", "stop")


def check():
    if os.geteuid() == 0:
        raise RuntimeError("Запустите как обычный пользователь с правом выполнять initdb.")
    br = shutil.which("pgbackrest")
    if not br:
        raise RuntimeError("Исполняемый файл pgbackrest нужен в PATH.")
    pg = Path(run("pg_config", "--bindir"))
    with tempfile.TemporaryDirectory(prefix="raduga-pitr-", dir="/tmp") as directory:
        work = Path(directory)
        source, target = work / "source", work / "restored"
        origin, recovered = work / "origin-socket", work / "restored-socket"
        for path in [origin, recovered, target, work / "repo", work / "log", work / "lock", work / "spool"]:
            path.mkdir(mode=0o700)
        config = work / "pgbackrest.conf"
        config.write_text(
            f"[global]\nrepo1-path={work / 'repo'}\nlog-path={work / 'log'}\n"
            f"lock-path={work / 'lock'}\nspool-path={work / 'spool'}\nrepo1-retention-full=2\n"
            f"[raduga]\npg1-path={source}\npg1-socket-path={origin}\npg1-user=drprobe\n"
        )
        command = [br, f"--config={config}", "--stanza=raduga"]

        def sql(socket, statement):
            return run(pg / "psql", "-h", socket, "-p", "5432", "-U", "drprobe",
                       "-d", "postgres", "-qAtX", "-v", "ON_ERROR_STOP=1", "-c", statement)

        run(pg / "initdb", "-D", source, "-A", "trust", "-U", "drprobe", "--no-locale")
        with (source / "postgresql.conf").open("a") as settings:
            settings.write(f"\narchive_command = '{br} --config={config} --stanza=raduga archive-push %p'\n")
        with cluster(pg, source, origin, "on"):
            run(*command, "stanza-create")
            run(*command, "check")
            sql(origin, "CREATE TABLE dr_marker (id text PRIMARY KEY)")
            run(*command, "--type=full", "backup")
            sql(origin, "INSERT INTO dr_marker VALUES ('keep')")
            lsn = sql(origin, "SELECT pg_create_restore_point('raduga_verified_cut')")
            sql(origin, "INSERT INTO dr_marker VALUES ('after_cut')")
            sql(origin, "SELECT pg_switch_wal()")
            run(*command, "check")
            run(*command, f"--pg1-path={target}", "--type=name", "--target=raduga_verified_cut",
                "--target-action=pause", "restore")
            # У восстановленного кластера свои socket и PGDATA. Запись в архив источника запрещена.
            with cluster(pg, target, recovered, "off"):
                deadline = time.monotonic() + 30
                while sql(recovered, "SELECT pg_get_wal_replay_pause_state()") != "paused":
                    if time.monotonic() >= deadline:
                        raise RuntimeError("Восстановление не достигло целевой точки.")
                    time.sleep(0.1)
                rows = sql(recovered, "SELECT id FROM dr_marker ORDER BY id")
                original_rows = sql(origin, "SELECT count(*) FROM dr_marker")
                if rows != "keep" or original_rows != "2":
                    raise RuntimeError("Нарушена проверяемая граница восстановления.")
                return {"postgres": sql(recovered, "SHOW server_version"), "pgbackrest": run(br, "version"),
                        "target_lsn": lsn, "original_rows": 2, "restored_rows": 1, "replay": "paused"}


if __name__ == "__main__":
    print(json.dumps(check(), ensure_ascii=False, indent=2))
