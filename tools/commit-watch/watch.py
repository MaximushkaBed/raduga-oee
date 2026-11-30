#!/usr/bin/env python3
"""Журнал наблюдаемых публикаций веток origin. Запускается отдельно от рабочих процессов."""
import argparse
import datetime as dt
import errno
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
from uuid import UUID


def try_lock(file):
    """Один сборщик на журнал. ОС освобождает блокировку при закрытии файла или процесса."""
    if os.name == "nt":
        import msvcrt

        file.seek(0)
        try:
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            if exc.errno not in (errno.EACCES, errno.EAGAIN, errno.EDEADLK):
                raise
            return False
    else:
        import fcntl

        try:
            fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return False
    return True


def utc():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def decode(data):
    return data.decode("utf-8", errors="backslashreplace")


def git(repo, *args, allowed=(0,)):
    command = ["git", "-C", str(repo), "-c", "core.hooksPath=/dev/null", "-c",
               "core.fsmonitor=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0",
               "-c", "credential.interactive=false", *args]
    result = subprocess.run(command, capture_output=True, timeout=180,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                            env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never",
                                 "GIT_OPTIONAL_LOCKS": "0"})
    if result.returncode not in allowed:
        # stderr Git иногда содержит адрес origin с учётными данными.
        raise RuntimeError(f"git {args[0]} завершился с кодом {result.returncode}")
    return result


def init_db(path):
    db = sqlite3.connect(path, timeout=10)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    db.executescript("""
        CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS branches(name TEXT PRIMARY KEY, sha TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS commits(sha TEXT PRIMARY KEY, parents TEXT, author TEXT,
            committed_at TEXT, subject TEXT, message TEXT, files TEXT, seen_at TEXT);
        CREATE TABLE IF NOT EXISTS changes(id INTEGER PRIMARY KEY, seen_at TEXT,
            kind TEXT, ref TEXT, old_sha TEXT, new_sha TEXT);
        CREATE TABLE IF NOT EXISTS arrivals(change_id INTEGER REFERENCES changes,
            sha TEXT REFERENCES commits, PRIMARY KEY(change_id, sha));
    """)
    return db


def state(db, key, value):
    db.execute("INSERT OR REPLACE INTO state VALUES (?,?)", (key, value))


def branch_tips(repo):
    rows = git(repo, "for-each-ref", "--format=%(refname)%09%(objectname)%09%(symref)",
               "refs/remotes/origin/").stdout
    tips = {}
    for line in decode(rows).splitlines():
        ref, sha, symref = line.split("\t")
        if not symref:
            tips[ref.removeprefix("refs/remotes/origin/")] = sha
    return tips


def delta(repo, sha, parents, mode, parent=1):
    args = ["diff-tree", "-r", "--no-commit-id", "--no-renames", "--no-ext-diff", "--no-textconv"]
    if mode == "patch":
        args += ["-p", "--full-index", "--binary"]
    else:
        args += ["--numstat", "-z"]
    if parents:
        if not 1 <= parent <= len(parents):
            raise ValueError("Выбранного родителя нет у этого коммита")
        args.append(parents[parent - 1])
    else:
        if parent != 1:
            raise ValueError("У корневого коммита нет родителей")
        args.append("--root")
    return git(repo, *args, sha, "--").stdout


def store_commit(repo, db, sha, now):
    if db.execute("SELECT 1 FROM commits WHERE sha=?", (sha,)).fetchone():
        return
    raw = git(repo, "show", "-s", "--no-notes", "--no-show-signature", "--encoding=UTF-8",
              "--format=%P%x00%an%x00%cI%x00%s%x00%B", sha, "--").stdout
    parents_line, author, committed_at, subject, body = decode(raw).split("\0", 4)
    parents = parents_line.split()
    files = []
    for row in delta(repo, sha, parents, "stat").split(b"\0"):
        if row:
            added, removed, path = row.split(b"\t", 2)
            files.append({"path": decode(path), "added": int(added) if added != b"-" else None,
                          "deleted": int(removed) if removed != b"-" else None})
    db.execute("INSERT INTO commits VALUES (?,?,?,?,?,?,?,?)",
               (sha, json.dumps(parents), author, committed_at, subject, body.removesuffix("\n"),
                json.dumps(files, ensure_ascii=False), now))


def sync(repo, db):
    opts = ["--unshallow"] if git(repo, "rev-parse", "--is-shallow-repository").stdout.strip() == b"true" else []
    git(repo, "fetch", "--atomic", "--prune", "--no-tags", "--no-recurse-submodules",
        "--no-write-fetch-head", *opts, "origin", "+refs/heads/*:refs/remotes/origin/*")
    now = utc()
    old = dict(db.execute("SELECT name, sha FROM branches"))
    new = branch_tips(repo)
    initial = db.execute("SELECT 1 FROM state WHERE key='last_success'").fetchone() is None
    with db:
        for ref in sorted(old.keys() | new.keys()):
            before, after = old.get(ref), new.get(ref)
            if before == after:
                continue
            if after is None:
                kind = "deleted"
            elif before is None:
                kind = "baseline" if initial else "created"
            else:
                result = git(repo, "merge-base", "--is-ancestor", before, after, allowed=(0, 1))
                kind = "advanced" if result.returncode == 0 else "rewritten"
            change = db.execute("INSERT INTO changes(seen_at,kind,ref,old_sha,new_sha) VALUES(?,?,?,?,?)",
                                (now, kind, ref, before, after)).lastrowid
            if after is None:
                db.execute("DELETE FROM branches WHERE name=?", (ref,))
                continue
            # Держим граф объектов для просмотра даже после force-push, удаления ветки и GC.
            git(repo, "update-ref", f"refs/raduga-watch/archive/{after}", after)
            revisions = [after] if before is None else [after, "^" + before]
            for sha in decode(git(repo, "rev-list", "--reverse", "--topo-order", *revisions, "--").stdout).splitlines():
                store_commit(repo, db, sha, now)
                db.execute("INSERT INTO arrivals VALUES (?,?)", (change, sha))
            db.execute("INSERT OR REPLACE INTO branches VALUES (?,?)", (ref, after))
        state(db, "last_success", now)
        state(db, "last_error", "")


def checkout_status(repo):
    current = decode(git(repo, "symbolic-ref", "--short", "-q", "HEAD", allowed=(0, 1)).stdout).strip()
    upstream = git(repo, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}", allowed=(0, 128))
    result = {"branch": current or None, "upstream": None, "ahead": None, "behind": None,
              "dirty": bool(git(repo, "status", "--porcelain=v1", "-z").stdout)}
    if upstream.returncode == 0:
        result["upstream"] = decode(upstream.stdout).strip()
        counts = git(repo, "rev-list", "--left-right", "--count", "HEAD...@{upstream}").stdout.split()
        result["ahead"], result["behind"] = map(int, counts)
    return result


def fast_forward_main(repo, db):
    """Обновить открытую main до записанной головы origin/main, если Git может сохранить работу пользователя."""
    branch = git(repo, "symbolic-ref", "-q", "HEAD", allowed=(0, 1)).stdout.strip()
    upstream = git(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/main").stdout.strip()
    tip = db.execute("SELECT sha FROM branches WHERE name='main'").fetchone()
    if branch != b"refs/heads/main" or upstream != b"refs/remotes/origin/main" or tip is None:
        return "other_checkout"
    before = decode(git(repo, "rev-parse", "HEAD").stdout).strip()
    target = tip[0]
    if before == target:
        return "up_to_date"
    ahead, behind = map(int, git(repo, "rev-list", "--left-right", "--count", f"{before}...{target}").stdout.split())
    if ahead:
        return "diverged" if behind else "local_ahead"
    git_dir = Path(decode(git(repo, "rev-parse", "--absolute-git-dir").stdout).strip())
    if any((git_dir / marker).exists() for marker in (
        "index.lock", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply",
        "rebase-merge", "sequencer", "BISECT_START",
    )):
        return "git_in_progress"
    if git(repo, "symbolic-ref", "-q", "HEAD", allowed=(0, 1)).stdout.strip() != branch:
        return "other_checkout"
    # Даже игнорируемые файлы (.env и т. п.) и индекс должны пережить фоновое обновление.
    merged = git(repo, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore", "--no-squash",
                 "--quiet", target, allowed=(0, 1, 128))
    if merged.returncode != 0:
        return "blocked"
    state(db, "last_fast_forward", f"{utc()} {before}..{target}")
    return "updated"


def notify_codex(repo, db, thread, executable):
    """Передать границы новых событий только указанному чату. Содержимое коммитов остаётся в журнале."""
    cursor = int(db.execute("SELECT value FROM state WHERE key='notify_cursor'").fetchone()[0])
    latest = db.execute("SELECT coalesce(max(id),0) FROM changes").fetchone()[0]
    if latest <= cursor:
        return
    pending = db.execute("SELECT min(id) FROM changes WHERE id>? AND kind!='baseline'", (cursor,)).fetchone()[0]
    if pending is not None:
        message = (
            f"Автоуведомление raduga-oee. В журнале origin новые события {pending}–{latest}. "
            f"Прочитай python3 tools/commit-watch/watch.py recent --after {pending - 1} --limit 100 --files "
            "и status. Изучи нужный diff через show SHA --patch и кратко сообщи, что поменялось, "
            "есть ли пересечение с текущей работой и обновилась ли main. Это запрос на обзор."
        )
        result = subprocess.run([executable, "queue", "--thread", thread, "--message", message,
                                 "--resume", "-C", str(repo)], cwd=repo, capture_output=True,
                                timeout=45, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if result.returncode != 0:
            raise RuntimeError(f"codex queue: код {result.returncode}")
        state(db, "last_queued", f"{utc()} #{pending}..#{latest}")
        # CLI подтверждает очередь даже при недоступном чате. Вторую копию сообщения тогда не отправляем.
        deferred = b"could not resume thread" in (result.stderr + result.stdout).lower()
        state(db, "last_queue_resume", "deferred" if deferred else "requested")
    state(db, "notify_cursor", str(latest))


def read_changes(db, after, limit, author, include_files):
    """Фильтр автора применяется до лимита событий и повторно к коммитам смешанной публикации."""
    filters = []
    args = []
    if after is not None:
        filters.append("ch.id > ?")
        args.append(after)
    if author is not None:
        filters.append("""EXISTS (SELECT 1 FROM arrivals a JOIN commits c ON c.sha=a.sha
                                  WHERE a.change_id=ch.id AND c.author=?)""")
        args.append(author)
    where = " WHERE " + " AND ".join(filters) if filters else ""
    direction = "ASC" if after is not None else "DESC"
    changes = db.execute(f"SELECT ch.* FROM changes ch{where} ORDER BY ch.id {direction} LIMIT ?", (*args, limit))
    events = []
    for row in changes:
        event = dict(row)
        fields = "c.sha,c.author,c.subject,c.message" + (",c.files" if include_files else "")
        query = f"SELECT {fields} FROM arrivals a JOIN commits c ON c.sha=a.sha WHERE a.change_id=?"
        params = [row["id"]]
        if author is not None:
            query += " AND c.author=?"
            params.append(author)
        commits = [dict(c) for c in db.execute(query + " ORDER BY a.rowid", params)]
        if include_files:
            for commit in commits:
                commit["files"] = json.loads(commit["files"])
        event["commits"] = commits
        events.append(event)
    return events


def cli():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    state_dir = Path(os.environ.get("XDG_STATE_HOME", Path.home() / ".local/state"))
    parser.add_argument("--state-dir", type=Path, default=state_dir / "raduga-commit-watch")
    cmd = parser.add_subparsers(dest="command", required=True)
    poll = cmd.add_parser("sync")
    poll.add_argument("--ff-only", action="store_true", help="Обновлять открытую main до origin/main")
    poll.add_argument("--codex-thread", type=UUID, help="UUID чата для уведомлений о новых публикациях")
    poll.add_argument("--codex-exe", default="codex", help="Путь к Codex CLI с командой queue")
    cmd.add_parser("status")
    recent = cmd.add_parser("recent")
    recent.add_argument("--limit", type=int, default=10)
    recent.add_argument("--after", type=int, help="Номер последнего обработанного события; 0 начинает обход")
    follow = cmd.add_parser("follow", help="Показывать новые публикации из журнала по мере поступления")
    follow.add_argument("--after", type=int, help="Продолжить с номера события; по умолчанию ждать новых")
    for reader in (recent, follow):
        reader.add_argument("--author", help="Точное имя автора Git, например Оксана")
        reader.add_argument("--files", action="store_true", help="Показать пути и число изменённых строк")
    show = cmd.add_parser("show")
    show.add_argument("sha")
    show.add_argument("--patch", action="store_true")
    show.add_argument("--parent", type=int, default=1)
    args = parser.parse_args()
    os.umask(0o077)
    repo = Path(decode(git(args.repo, "rev-parse", "--show-toplevel").stdout).strip()).resolve()
    common = decode(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").stdout).strip()
    directory = args.state_dir.resolve()
    if args.command == "sync":
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / "history.sqlite3"
    if args.command != "sync" and not path.exists():
        raise ValueError("Журнал ещё не создан")
    db = init_db(path)

    def check_identity():
        identity = db.execute("SELECT value FROM state WHERE key='git_dir'").fetchone()
        if identity and identity[0] != common:
            raise ValueError("Каталог состояния привязан к другому Git-репозиторию")

    if args.command == "sync":
        with (directory / "sync.lock").open("a+b") as lock:
            if not try_lock(lock):
                return
            check_identity()
            with db:
                state(db, "git_dir", common)
                state(db, "last_attempt", utc())
                if args.codex_thread:
                    thread = str(args.codex_thread)
                    previous = db.execute("SELECT value FROM state WHERE key='notify_thread'").fetchone()
                    if previous is None or previous[0] != thread:
                        state(db, "notify_thread", thread)
                        latest = db.execute("SELECT coalesce(max(id),0) FROM changes").fetchone()[0]
                        state(db, "notify_cursor", str(latest))
                        state(db, "last_queued", "")
                        state(db, "last_queue_resume", "")
            try:
                sync(repo, db)
                if args.ff_only:
                    with db:
                        state(db, "last_pull_result", fast_forward_main(repo, db))
                if args.codex_thread:
                    with db:
                        notify_codex(repo, db, thread, args.codex_exe)
            except Exception as exc:
                with db:
                    state(db, "last_error", f"{utc()} {type(exc).__name__}: {exc}")
                raise
        return
    check_identity()
    if args.command == "status":
        out = {"state": dict(db.execute("SELECT key,value FROM state")),
               "branches": dict(db.execute("SELECT name,sha FROM branches ORDER BY name")),
               "commit_count": db.execute("SELECT count(*) FROM commits").fetchone()[0],
               "last_change_id": db.execute("SELECT coalesce(max(id),0) FROM changes").fetchone()[0],
               "checkout": checkout_status(repo)}
    elif args.command in ("recent", "follow"):
        if args.after is not None and args.after < 0:
            raise ValueError("after должен быть неотрицательным")
        if args.command == "recent":
            if not 1 <= args.limit <= 1000:
                raise ValueError("limit должен быть в диапазоне 1–1000")
            out = read_changes(db, args.after, args.limit, args.author, args.files)
        else:
            cursor = args.after
            if cursor is None:
                cursor = db.execute("SELECT coalesce(max(id),0) FROM changes").fetchone()[0]
            try:
                while True:
                    # Запоминаем верхнюю границу до чтения, чтобы не пропустить параллельную публикацию.
                    latest = db.execute("SELECT coalesce(max(id),0) FROM changes").fetchone()[0]
                    if latest > cursor:
                        events = read_changes(db, cursor, 100, args.author, args.files)
                        for event in events:
                            print(json.dumps(event, ensure_ascii=False), flush=True)
                        cursor = events[-1]["id"] if events else latest
                        continue
                    time.sleep(2)
            except KeyboardInterrupt:
                return
    else:
        if not 4 <= len(args.sha) <= 64 or any(ch not in "0123456789abcdef" for ch in args.sha):
            raise ValueError("Укажите SHA коммита")
        rows = list(db.execute("SELECT * FROM commits WHERE sha LIKE ? LIMIT 2", (args.sha+"%",)))
        if len(rows) != 1:
            raise ValueError("SHA не найден или неоднозначен")
        out = dict(rows[0])
        out["parents"] = json.loads(out["parents"])
        if args.patch:
            sys.stdout.buffer.write(delta(repo,out["sha"],out["parents"],"patch",args.parent))
            return
        out["files"] = json.loads(out["files"])
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    if sys.stdout is not None:
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        cli()
    except (OSError, ValueError, RuntimeError, sqlite3.Error, subprocess.SubprocessError) as error:
        sys.exit(f"commit-watch: {error}")
