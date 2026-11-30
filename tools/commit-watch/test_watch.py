"""Контракт наблюдателя на двух одноразовых клонах и локальном bare origin."""
import json
from pathlib import Path
import selectors
import subprocess
import sys
import tempfile
import unittest


class WatchTest(unittest.TestCase):
    def test_shared_history_force_push_deletion_and_dirty_checkout(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            remote, publisher, reader = (root / name for name in ("origin", "publisher", "reader"))

            def git(path, *args):
                return subprocess.check_output(["git", "-C", str(path), *args], stderr=subprocess.DEVNULL).decode().strip()

            git(root, "init", "--bare", "-b", "main", str(remote))
            git(root, "clone", str(remote), str(publisher))
            git(publisher, "config", "user.email", "fixture@example.invalid")
            git(publisher, "config", "user.name", "Тест")
            file = publisher / "файл.txt"
            file.write_text("исходник\n")
            git(publisher, "add", ".")
            git(publisher, "commit", "-m", "Основание")
            first = git(publisher, "rev-parse", "HEAD")
            git(publisher, "push", "origin", "HEAD:main", "HEAD:shared")
            git(root, "clone", str(remote), str(reader))
            head = git(reader, "rev-parse", "HEAD")
            (reader / "файл.txt").write_text("пользовательская работа\n")

            def watch(*args, check=True):
                result = subprocess.run([sys.executable, str(Path(__file__).with_name("watch.py")),
                                         "--repo", str(reader), "--state-dir", str(root / "state"), *args],
                                        capture_output=True, check=check)
                return result.stdout

            watch("sync")
            state = json.loads(watch("status"))
            self.assertEqual(state["commit_count"], 1)
            self.assertEqual(len(json.loads(watch("recent"))), 2)
            self.assertTrue(state["checkout"]["dirty"])
            watch("sync")
            self.assertEqual(json.loads(watch("status"))["last_change_id"], state["last_change_id"])
            git(publisher, "config", "user.name", "Оксана")
            file.write_text("вторая версия\n")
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
                [sys.executable, str(Path(__file__).with_name("watch.py")), "--repo", str(reader),
                 "--state-dir", str(root / "state"), "follow", "--author", "Оксана", "--files", "--after", "0"],
                stdout=subprocess.PIPE,
            )
            try:
                with selectors.DefaultSelector() as selector:
                    selector.register(process.stdout, selectors.EVENT_READ)
                    self.assertTrue(selector.select(timeout=5), "Не пришло событие автора")
                    self.assertEqual(json.loads(process.stdout.readline()), author_events[-1])
                    self.assertEqual(json.loads(process.stdout.readline()), author_events[0])
                    file.write_text("новое наблюдение\n")
                    git(publisher, "commit", "-am", "Новое изменение")
                    third = git(publisher, "rev-parse", "HEAD")
                    git(publisher, "push", "origin", "HEAD:live")
                    watch("sync")
                    self.assertTrue(selector.select(timeout=7), "Читатель пропустил новую ветку")
                    live = json.loads(process.stdout.readline())
                    self.assertEqual(live["ref"], "live")
                    self.assertEqual(live["commits"][-1]["sha"], third)
            finally:
                process.terminate()
                process.wait(timeout=5)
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
            self.assertEqual((reader / "файл.txt").read_text(), "пользовательская работа\n")
            # После ошибки fetch прежняя успешная отсечка и история сохраняются.
            last = json.loads(watch("status"))
            git(reader, "remote", "set-url", "origin", str(root / "absent"))
            watch("sync", check=False)
            failed = json.loads(watch("status"))
            self.assertEqual(failed["last_change_id"], last["last_change_id"])
            self.assertEqual(failed["state"]["last_success"], last["state"]["last_success"])
            self.assertTrue(failed["state"]["last_error"])


if __name__ == "__main__":
    unittest.main()
