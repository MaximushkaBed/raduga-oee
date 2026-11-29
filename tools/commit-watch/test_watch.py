"""Контракт наблюдателя на двух одноразовых клонах и локальном bare origin."""
import json
from pathlib import Path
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
            final_id = json.loads(watch("status"))["last_change_id"]
            self.assertEqual([e["id"] for e in events], [final_id, final_id - 1])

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
