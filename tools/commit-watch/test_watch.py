"""Контракт наблюдателя на двух одноразовых клонах и локальном bare origin."""
import json
from pathlib import Path
from queue import Queue
import subprocess
import sys
import tempfile
from threading import Thread
import unittest
from unittest.mock import patch

import watch as watcher


def git(path, *args):
    return subprocess.check_output(["git", "-C", str(path), *args], stderr=subprocess.DEVNULL).decode().strip()


def command(root, *args):
    return [sys.executable, str(Path(__file__).with_name("watch.py")), "--repo", str(root / "reader"),
            "--state-dir", str(root / "state"), *args]


class WatchTest(unittest.TestCase):
    def test_shared_history_force_push_deletion_and_dirty_checkout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote, publisher, reader = (root / name for name in ("origin", "publisher", "reader"))

            git(root, "init", "--bare", "-b", "main", str(remote))
            git(root, "clone", str(remote), str(publisher))
            git(publisher, "config", "user.email", "fixture@example.invalid")
            git(publisher, "config", "user.name", "Тест")
            file = publisher / "файл.txt"
            file.write_text("исходник\n", encoding="utf-8")
            git(publisher, "add", ".")
            git(publisher, "commit", "-m", "Основание")
            first = git(publisher, "rev-parse", "HEAD")
            git(publisher, "push", "origin", "HEAD:main", "HEAD:shared")
            git(root, "clone", str(remote), str(reader))
            head = git(reader, "rev-parse", "HEAD")
            (reader / "файл.txt").write_text("пользовательская работа\n", encoding="utf-8")

            def watch(*args, check=True):
                result = subprocess.run(command(root, *args), capture_output=True, check=check)
                return result.stdout

            watch("sync")
            state = json.loads(watch("status"))
            self.assertEqual(state["commit_count"], 1)
            self.assertEqual(len(json.loads(watch("recent"))), 2)
            self.assertTrue(state["checkout"]["dirty"])
            watch("sync")
            self.assertEqual(json.loads(watch("status"))["last_change_id"], state["last_change_id"])
            git(publisher, "config", "user.name", "Оксана")
            file.write_text("вторая версия\n", encoding="utf-8")
            git(publisher, "commit", "-am", "Вторая", "-m", "Тело сообщения")
            second = git(publisher, "rev-parse", "HEAD")
            git(publisher, "push", "origin", "HEAD:main", "HEAD:temporary")
            watch("sync")
            events = json.loads(watch("recent", "--after", str(state["last_change_id"])))
            self.assertEqual({e["kind"] for e in events}, {"created", "advanced"})
            self.assertEqual(json.loads(watch("status"))["checkout"]["behind"], 1)
            self.assertEqual(json.loads(watch("show", second))["files"][0],
                             {"path": "файл.txt", "added": 1, "deleted": 1})
            self.assertIn("Тело сообщения", json.loads(watch("show", second))["message"])
            git(publisher, "push", "origin", "+" + first + ":main", ":temporary")
            watch("sync")
            events = json.loads(watch("recent", "--limit", "2"))
            self.assertEqual({e["kind"] for e in events}, {"deleted", "rewritten"})
            rewrite_id = json.loads(watch("status"))["last_change_id"]
            self.assertEqual([e["id"] for e in events], [rewrite_id, rewrite_id - 1])
            author_events = json.loads(watch("recent", "--author", "Оксана", "--files", "--limit", "2"))
            self.assertEqual({e["ref"] for e in author_events}, {"main", "temporary"})
            for arrival in author_events:
                self.assertEqual([c["sha"] for c in arrival["commits"]], [second])
                self.assertEqual(arrival["commits"][0]["files"], json.loads(watch("show", second))["files"])
            self.assertEqual(json.loads(watch("recent", "--author", "Другой автор")), [])
            forward = json.loads(watch("recent", "--author", "Оксана", "--after", str(state["last_change_id"])))
            self.assertEqual([e["id"] for e in forward], [e["id"] for e in reversed(author_events)])
            # Читатель восстанавливает пропущенные события из журнала, даже когда ветки уже удалены.
            process = subprocess.Popen(
                command(root, "follow", "--author", "Оксана", "--files", "--after", "0"),
                stdout=subprocess.PIPE,
            )
            lines = Queue()

            def read_lines():
                for line in process.stdout:
                    lines.put(line)

            pump = Thread(target=read_lines)
            pump.start()
            try:
                self.assertEqual(json.loads(lines.get(timeout=7)), author_events[-1])
                self.assertEqual(json.loads(lines.get(timeout=7)), author_events[0])
                file.write_text("новое наблюдение\n", encoding="utf-8")
                git(publisher, "commit", "-am", "Новое изменение")
                third = git(publisher, "rev-parse", "HEAD")
                git(publisher, "push", "origin", "HEAD:live")
                watch("sync")
                live = json.loads(lines.get(timeout=7))
                self.assertEqual(live["ref"], "live")
                self.assertEqual(live["commits"][-1]["sha"], third)
            finally:
                process.terminate()
                process.wait(timeout=5)
                pump.join(timeout=5)
                process.stdout.close()
            final_id = json.loads(watch("status"))["last_change_id"]

            # Размер страницы меньше накопленного журнала, первая отсечка задаётся явно.
            pages = []
            cursor = 0
            for _ in range(final_id + 1):
                page = json.loads(watch("recent", "--after", str(cursor), "--limit", "2"))
                if not page:
                    break
                self.assertLessEqual(len(page), 2)
                pages.append([event["id"] for event in page])
                cursor = page[-1]["id"]
            else:
                self.fail("Обход журнала по курсору не завершился")
            self.assertGreater(len(pages), 1)
            self.assertEqual([event for page in pages for event in page], list(range(1, final_id + 1)))
            self.assertEqual(json.loads(watch("recent", "--after", str(final_id))), [])
            git(reader, "reflog", "expire", "--expire=now", "--all")
            git(reader, "gc", "--prune=now")
            self.assertIn("+вторая версия".encode(), watch("show", second[:9], "--patch"))
            self.assertEqual(git(reader, "rev-parse", "HEAD"), head)
            self.assertEqual((reader / "файл.txt").read_text(encoding="utf-8"), "пользовательская работа\n")
            # После ошибки fetch прежняя успешная отсечка и история сохраняются.
            last = json.loads(watch("status"))
            git(reader, "remote", "set-url", "origin", str(root / "absent"))
            watch("sync", check=False)
            failed = json.loads(watch("status"))
            self.assertEqual(failed["last_change_id"], last["last_change_id"])
            self.assertEqual(failed["state"]["last_success"], last["state"]["last_success"])
            self.assertTrue(failed["state"]["last_error"])

    def test_background_pull_respects_checkout_and_retries_without_another_push(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote, publisher, reader = (root / name for name in ("origin", "publisher", "reader"))
            git(root, "init", "--bare", "-b", "main", str(remote))
            git(root, "clone", str(remote), str(publisher))
            git(publisher, "config", "user.email", "fixture@example.invalid")
            git(publisher, "config", "user.name", "Publisher")
            (publisher / "app.txt").write_text("one\n", encoding="utf-8")
            git(publisher, "add", ".")
            git(publisher, "commit", "-m", "Initial")
            git(publisher, "push", "origin", "main")
            git(root, "clone", str(remote), str(reader))

            def poll():
                subprocess.run(command(root, "sync", "--ff-only"), check=True)
                return json.loads(subprocess.check_output(command(root, "status")))["state"]["last_pull_result"]

            self.assertEqual(poll(), "up_to_date")
            initial = git(reader, "rev-parse", "HEAD")
            (publisher / "app.txt").write_text("two\n", encoding="utf-8")
            (publisher / "incoming.txt").write_text("published\n", encoding="utf-8")
            git(publisher, "add", ".")
            git(publisher, "commit", "-m", "Update")
            git(publisher, "push", "origin", "main")
            target = git(publisher, "rev-parse", "HEAD")
            git(reader, "switch", "-c", "other")
            self.assertEqual(poll(), "other_checkout")
            self.assertEqual(git(reader, "rev-parse", "HEAD"), initial)
            git(reader, "switch", "main")
            marker = reader / ".git" / "BISECT_START"
            marker.write_text("main\n", encoding="ascii")
            self.assertEqual(poll(), "git_in_progress")
            marker.unlink()
            (reader / "app.txt").write_text("work in progress\n", encoding="utf-8")
            git(reader, "config", "merge.autoStash", "true")
            self.assertEqual(poll(), "blocked")
            self.assertEqual((reader / "app.txt").read_text(), "work in progress\n")
            git(reader, "restore", "--", "app.txt")
            incoming = reader / "incoming.txt"
            incoming.write_text("keep me\n", encoding="utf-8")
            self.assertEqual(poll(), "blocked")
            with (reader / ".git" / "info" / "exclude").open("a", encoding="utf-8") as exclude:
                exclude.write("\nincoming.txt\n")
            self.assertEqual(poll(), "blocked")
            self.assertEqual(git(reader, "rev-parse", "HEAD"), initial)
            incoming.rename(reader / "local-notes.txt")
            self.assertEqual(poll(), "updated")
            self.assertEqual(git(reader, "rev-parse", "HEAD"), target)
            self.assertEqual((reader / "local-notes.txt").read_text(), "keep me\n")
            self.assertEqual(poll(), "up_to_date")
            git(reader, "-c", "user.name=Local", "-c", "user.email=local@example.invalid",
                "commit", "--allow-empty", "-m", "Unpublished")
            local = git(reader, "rev-parse", "HEAD")
            self.assertEqual(poll(), "local_ahead")
            git(publisher, "commit", "--allow-empty", "-m", "Another publication")
            git(publisher, "push", "origin", "main")
            self.assertEqual(poll(), "diverged")
            self.assertEqual(git(reader, "rev-parse", "HEAD"), local)

    def test_notification_skips_baseline_and_retries_delivery(self):
        db = watcher.init_db(":memory:")
        self.addCleanup(db.close)
        watcher.state(db, "notify_cursor", "0")
        db.execute("INSERT INTO changes(kind) VALUES ('baseline')")
        with patch.object(watcher.subprocess, "run") as send:
            watcher.notify_codex(Path.cwd(), db, "test-thread", "codex")
            send.assert_not_called()
            db.execute("INSERT INTO changes(kind) VALUES ('advanced'), ('deleted')")
            send.return_value.returncode = 1
            with self.assertRaises(RuntimeError):
                watcher.notify_codex(Path.cwd(), db, "test-thread", "codex")
            send.return_value.returncode = 0
            send.return_value.stdout = b"Queued message"
            send.return_value.stderr = b"Warning: message was queued, but could not resume thread"
            watcher.notify_codex(Path.cwd(), db, "test-thread", "codex")
            self.assertEqual(db.execute("SELECT value FROM state WHERE key='last_queue_resume'").fetchone()[0],
                             "deferred")
            args = send.call_args.args[0]
            self.assertEqual(args[:4], ["codex", "queue", "--thread", "test-thread"])
            self.assertIn("--after 1", args[args.index("--message") + 1])
            self.assertIn("--resume", args)
            watcher.notify_codex(Path.cwd(), db, "test-thread", "codex")
            self.assertEqual(send.call_count, 2)

    def test_second_poll_waits_for_the_next_tick(self):
        with tempfile.TemporaryDirectory() as directory:
            lock = Path(directory) / "sync.lock"
            with lock.open("a+b") as first, lock.open("a+b") as second:
                self.assertTrue(watcher.try_lock(first))
                self.assertFalse(watcher.try_lock(second))
            with lock.open("a+b") as next_poll:
                self.assertTrue(watcher.try_lock(next_poll))


if __name__ == "__main__":
    unittest.main()
