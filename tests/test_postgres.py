"""Set TEST_DATABASE_URL to opt in. Each run gets a new temporary schema."""

import os
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch


@unittest.skipUnless(
    os.environ.get("TEST_DATABASE_URL"),
    "Set TEST_DATABASE_URL for the PostgreSQL integration test",
)
class ProductionAPI(unittest.TestCase):
    def test_import_analysis_and_decision(self):
        import psycopg
        from fastapi.testclient import TestClient
        from psycopg import sql
        from psycopg.conninfo import make_conninfo

        from backend.api import app
        from backend.store import connect, seed
        from backend.worker import process

        uri = os.environ["TEST_DATABASE_URL"]
        schema = "test_" + uuid.uuid4().hex
        with psycopg.connect(uri, autocommit=True) as admin:
            admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
            try:
                test_uri = make_conninfo(uri, options="-csearch_path=" + schema)
                password = uuid.uuid4().hex
                with patch.dict(
                    os.environ, DATABASE_URL=test_uri, RADUGA_MASTER_PASSWORD=password
                ):
                    seed()
                    with TestClient(app) as api:
                        url = "/api/v1"
                        self.assertEqual(api.get(url + "/shifts").status_code, 401)
                        self.assertEqual(
                            api.post(
                                url + "/login",
                                json={"username": "sergey", "password": password},
                            ).status_code,
                            200,
                        )
                        folder = (
                            Path(__file__).resolve().parents[1]
                            / "materials/data/participant/basic/S01"
                        )
                        files = {p.name: p.read_bytes() for p in folder.glob("*.csv")}

                        def preview():
                            response = api.post(
                                url + "/imports/preview",
                                files=[
                                    ("files", (name, raw, "text/csv"))
                                    for name, raw in files.items()
                                ],
                            )
                            self.assertEqual(response.status_code, 200, response.text)
                            return url + "/imports/" + response.json()["id"] + "/commit"

                        commit = preview()
                        self.assertEqual(api.get(url + "/shifts").json(), [])
                        sid = api.post(commit).json()["ids"][0]
                        self.assertEqual(api.post(commit).json()["ids"], [sid])
                        files["notes.csv"] = files["notes.csv"].replace(b".", b"!")
                        self.assertEqual(api.post(preview()).status_code, 409)
                        path = url + "/shifts/" + str(sid)
                        stop = path + "/events/S01-D0"
                        initial = api.get(path).json()
                        ep_path = path + "/episodes/1"
                        self.assertEqual(len(initial["episodes"]), 4)
                        page = api.get(ep_path, params={"limit": 6}).json()
                        self.assertEqual(
                            [r["cycle_no"] for r in page["cycles"]], list(range(88, 94))
                        )
                        self.assertEqual(page["next_offset"], 6)
                        self.assertEqual(page["evidence"], [])
                        self.assertEqual(
                            api.get(ep_path + "?offset=59").json()["next_offset"], None
                        )
                        self.assertEqual(api.get(path + "/episodes/5").status_code, 404)
                        self.assertEqual(initial["minutes"], {"pending": 50})
                        self.assertEqual(api.post(stop + "/analysis").status_code, 202)
                        self.assertTrue(process())
                        result = api.get(path).json()["events"][0]["analysis"]["result"]
                        self.assertEqual(
                            (result["category"], result["evidence_ids"]),
                            ("failure", ["S01-A0", "S01-N0"]),
                        )
                        body = {"category": "other", "expected_version": 0}
                        header = {"Idempotency-Key": str(uuid.uuid4())}
                        for _ in range(2):
                            self.assertEqual(
                                api.put(
                                    stop + "/decision", json=body, headers=header
                                ).json(),
                                {"revision": 1},
                            )
                        updated = api.get(path).json()
                        self.assertEqual(updated["metrics"], initial["metrics"])
                        self.assertEqual(
                            updated["minutes"], {"pending": 20, "other": 30}
                        )
                        self.assertEqual(len(updated["events"][0]["history"]), 1)

                        def change(cat):
                            return api.put(
                                stop + "/decision",
                                json={"category": cat, "expected_version": 1},
                                headers={"Idempotency-Key": str(uuid.uuid4())},
                            ).status_code

                        with ThreadPoolExecutor(2) as pool:
                            self.assertEqual(
                                sorted(pool.map(change, ["other", "failure"])),
                                [200, 409],
                            )
                        batch = api.post(url + "/imports/sample/advanced").json()
                        self.assertEqual(
                            api.post(
                                url + "/imports/" + batch["id"] + "/commit"
                            ).status_code,
                            200,
                        )
                        self.assertEqual(len(api.get(url + "/shifts").json()), 10)
                        cookie = api.cookies.get("session")
                    with TestClient(app) as restarted:
                        restarted.cookies.set("session", cookie)
                        self.assertEqual(
                            len(restarted.get(path).json()["events"][0]["history"]), 2
                        )
                        with connect() as conn:
                            conn.execute(
                                "UPDATE members SET role='admin' WHERE username='sergey'"
                            )
                        self.assertEqual(restarted.get(path).status_code, 403)
                        self.assertEqual(
                            restarted.put(
                                stop + "/decision", json=body, headers=header
                            ).status_code,
                            403,
                        )
                        with connect() as conn:
                            conn.execute(
                                "UPDATE members SET role='master',organization_id='another' WHERE username='sergey'"
                            )
                        self.assertEqual(restarted.get(path).status_code, 404)
                        self.assertEqual(restarted.get(ep_path).status_code, 404)
            finally:
                admin.execute(
                    sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema))
                )
