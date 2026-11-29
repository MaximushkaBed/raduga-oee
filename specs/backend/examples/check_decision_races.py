"""Конкурентное решение мастера и повтор команды на изолированном PostgreSQL.

Запуск и ожидаемый вывод описаны в specs/backend/examples/README.md.
"""

import json
import os
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from queue import Queue

from sqlalchemy import ForeignKey, UniqueConstraint, create_engine, func, select, text
from sqlalchemy.engine import URL
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


class Base(DeclarativeBase):
    pass


class Stop(Base):
    __tablename__ = "stop"
    id: Mapped[int] = mapped_column(primary_key=True)


class Revision(Base):
    __tablename__ = "revision"
    __table_args__ = (UniqueConstraint("stop_id", "author", "command_key"),)
    stop_id: Mapped[int] = mapped_column(ForeignKey("stop.id"), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    author: Mapped[str]
    command_key: Mapped[str]
    category: Mapped[str]
    comment: Mapped[str | None]


class VersionConflict(Exception):
    pass


class KeyReuse(Exception):
    pass


def confirm(session: Session, stop_id: int, author: str, key: str,
            expected: int, category: str, comment: str | None = None) -> int:
    """Вызывающая операция проверяет права, открывает транзакцию и фиксирует результат."""
    session.execute(select(Stop.id).where(Stop.id == stop_id).with_for_update()).scalar_one()
    # Повтору потерянного ответа принадлежит его исходная ревизия, даже после новой правки.
    previous = session.scalar(select(Revision).filter_by(stop_id=stop_id, author=author, command_key=key))
    if previous is not None:
        if (previous.version - 1, previous.category, previous.comment) != (expected, category, comment):
            raise KeyReuse(key)
        return previous.version

    # В READ COMMITTED этот запрос после получения блокировки уже видит предыдущий COMMIT.
    current = session.scalar(select(func.max(Revision.version)).where(Revision.stop_id == stop_id)) or 0
    if current != expected:
        raise VersionConflict(current)
    session.add(Revision(stop_id=stop_id, version=current + 1, author=author,
                         command_key=key, category=category, comment=comment))
    return current + 1


@contextmanager
def isolated_engine():
    """Поднимает собственный сервер с приватным Unix-сокетом и отключённым TCP."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
    bindir = Path(subprocess.check_output(["pg_config", "--bindir"], env=env, text=True).strip())
    with tempfile.TemporaryDirectory(dir="/tmp", prefix="raduga-decision-") as directory:
        work = Path(directory)
        data = work / "db"

        def run(*args):
            subprocess.run(args, env=env, check=True, stdout=subprocess.DEVNULL, timeout=40)

        run(bindir / "initdb", "-D", data, "-A", "trust", "-U", "probe", "--no-locale", "--encoding=UTF8")
        run(bindir / "pg_ctl", "-D", data, "-l", work / "postgres.log",
            "-o", f"-c listen_addresses= -k {work}", "-w", "start")
        try:
            engine = create_engine(URL.create("postgresql+psycopg", username="probe",
                                   database="postgres", query={"host": directory, "port": "5432"}),
                                   isolation_level="READ COMMITTED", connect_args={"connect_timeout": 5})
            try:
                yield engine
            finally:
                engine.dispose()
        finally:
            run(bindir / "pg_ctl", "-D", data, "-w", "-m", "fast", "stop")


def experiment(engine):
    Base.metadata.create_all(engine)
    with Session(engine) as session, session.begin():
        session.add(Stop(id=1))

    def send(author, key, expected, category, comment=None):
        with Session(engine) as session, session.begin():
            return confirm(session, 1, author, key, expected, category, comment)

    waiting_pid = Queue()

    def second_master():
        with Session(engine) as session, session.begin():
            waiting_pid.put(session.scalar(select(func.pg_backend_pid())))
            return confirm(session, 1, "master-B", "K2", 0, "changeover")

    with ThreadPoolExecutor(max_workers=1) as pool:
        with Session(engine) as first, first.begin():
            first_pid = first.scalar(select(func.pg_backend_pid()))
            assert confirm(first, 1, "master-A", "K1", 0, "failure") == 1
            competing = pool.submit(second_master)
            second_pid = waiting_pid.get(timeout=5)
            with engine.connect() as observer:
                deadline = time.monotonic() + 5
                while first_pid not in observer.scalar(select(func.pg_blocking_pids(second_pid))):
                    if time.monotonic() >= deadline:
                        raise TimeoutError("Ожидание блокировки не подтвердилось")
                    time.sleep(0.01)

        try:
            competing.result(timeout=5)
        except VersionConflict as exc:
            assert exc.args == (1,)
        else:
            raise AssertionError("Ожидался конфликт версии")

    assert send("master-B", "K3", 1, "changeover") == 2
    assert send("master-A", "K1", 0, "failure") == 1
    try:
        send("master-A", "K1", 0, "failure", "другая команда")
    except KeyReuse:
        pass
    else:
        raise AssertionError("Должен быть обнаружен повтор ключа с другим содержанием")

    with Session(engine) as session:
        rows = session.execute(select(Revision.version, Revision.category).order_by(Revision.version)).all()
        assert rows == [(1, "failure"), (2, "changeover")]
        return {"postgres": session.scalar(text("SHOW server_version")), "lock_wait_observed": True,
                "stale_writer_current": 1, "retry_of_K1": 1, "changed_payload_rejected": True,
                "history": [list(row) for row in rows]}


if __name__ == "__main__":
    with isolated_engine() as engine:
        print(json.dumps(experiment(engine), ensure_ascii=False, indent=2))
