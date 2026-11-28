"""Independent oracles and boundary cases for the shift accounting contract."""

import csv
import json
import unittest
from copy import deepcopy
from datetime import datetime, timedelta
from fractions import Fraction
from pathlib import Path
from random import Random

from backend.model import assess
from backend.production import duration, evidence, facts, parse

ROOT = Path(__file__).resolve().parents[1] / "materials"
DATA = ROOT / "data/participant"


def batch(folder):
    return {p.name: p.read_bytes() for p in folder.glob("*.csv")}


class ShiftAccounting(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.groups = {}
        for folder in (DATA / "basic/S01", DATA / "advanced"):
            for group in parse(batch(folder), ["TPA-01", "TPA-02"]):
                cls.groups[group["shifts"][0]["shift_id"]] = group
        cls.expected = json.loads(
            (ROOT / "contracts/expected_metrics.json").read_text()
        )["shifts"]

    def test_all_participant_metrics_and_conservation(self):
        self.assertEqual(len(self.groups), 10)
        for expected in self.expected:
            with self.subTest(shift=expected["shift"]):
                g = self.groups[expected["shift"]]
                m = facts(g)
                for field in (
                    "coverage",
                    "good",
                    "produced",
                    "rejected",
                    "fulfillment",
                    "availability",
                    "performance",
                    "quality",
                    "oee",
                ):
                    if expected[field] is None:
                        self.assertIsNone(m[field])
                    else:
                        self.assertAlmostEqual(m[field], expected[field], places=12)
                for field in ("run", "stop", "unknown"):
                    self.assertEqual(
                        m[field],
                        expected[
                            {
                                "run": "run_seconds",
                                "stop": "stop_seconds",
                                "unknown": "no_signal_seconds",
                            }[field]
                        ],
                    )
                self.assertEqual(
                    m["run"] + m["stop"] + m["unknown"], expected["planned_seconds"]
                )
                if m["complete"]:
                    self.assertAlmostEqual(
                        m["availability"] * m["performance"] * m["quality"],
                        m["oee"],
                        places=14,
                    )
                    self.assertAlmostEqual(
                        m["maximum"] - m["good"],
                        m["stop_loss"] + m["speed_loss"] + m["rejected"],
                    )

    def test_s01_physical_accounting(self):
        m = facts(self.groups["S01"])
        self.assertEqual(
            (m["maximum"], m["stop_loss"], m["speed_loss"], m["rejected"]),
            (1800, 200, 160, 72),
        )
        self.assertEqual((m["good"], m["shortage"]), (1368, 132))
        self.assertEqual(
            Fraction(400, 450) * Fraction(21600, 24000) * Fraction(1368, 1440),
            Fraction(19, 25),
        )
        self.assertEqual(m["oee"], 19 / 25)
        self.assertEqual(
            m["counterfactual"],
            {
                "produced": 1600,
                "expected_rejected": 80,
                "expected_good": 1520,
                "gain": 152,
                "oee": 38 / 45,
            },
        )

    def test_independent_cycle_oracle(self):
        # Derive time from cycle signals, production from cavity counts, and the
        # planned window from shift bounds minus the break schedule.
        for folder in (DATA / "basic/S01", DATA / "advanced"):

            def rows(name, folder=folder):
                with (folder / (name + ".csv")).open(
                    encoding="utf-8-sig", newline=""
                ) as f:
                    return list(csv.DictReader(f))

            cycles, breaks = rows("cycles"), rows("planned_breaks")
            for shift in rows("shifts"):
                sid = shift["shift_id"]
                m = facts(self.groups[sid])
                if not m["complete"]:
                    continue
                interval = lambda r: int(
                    (
                        datetime.fromisoformat(r["end"])
                        - datetime.fromisoformat(r["start"])
                    ).total_seconds()
                )
                t = interval(shift) - sum(
                    interval(b) for b in breaks if b["shift_id"] == sid
                )
                c = [r for r in cycles if r["shift_id"] == sid]
                work = sum(int(r["duration_s"]) for r in c)
                capacity = int(shift["active_cavities"])
                units = len(c) * capacity
                rejects = next(
                    int(q["rejected"]) for q in rows("quality") if q["shift_id"] == sid
                )
                a = Fraction(work, t)
                p = Fraction(len(c) * int(shift["ideal_cycle_s"]), work)
                q = Fraction(units - rejects, units)
                self.assertEqual(
                    tuple(map(float, (a, p, q, a * p * q))),
                    tuple(
                        m[k] for k in ("availability", "performance", "quality", "oee")
                    ),
                )

    def test_s08_rounding_and_s10_unknowns(self):
        m = facts(self.groups["S08"])
        self.assertEqual(round(100 * m["fulfillment"], 1), 100)
        self.assertEqual(m["shortage"], 1)
        m = facts(self.groups["S10"])
        self.assertEqual((m["unknown"], m["coverage"], m["good"]), (6000, 7 / 9, 2757))
        self.assertTrue(
            all(
                m[k] is None
                for k in (
                    "availability",
                    "performance",
                    "quality",
                    "oee",
                    "fulfillment",
                    "shortage",
                )
            )
        )

    def test_zero_denominators_and_observed_only(self):
        g = deepcopy(self.groups["S01"])
        for r in g["states"]:
            if r["state"] == "RUN":
                r["state"] = "STOP"
        g["quality"][0].update(produced=0, rejected=0)
        g["cycles"] = []
        g["shifts"][0]["target_good"] = 0
        m = facts(g)
        self.assertEqual(m["oee"], 0)
        self.assertTrue(
            all(m[k] is None for k in ("performance", "quality", "fulfillment"))
        )
        g["quality"][0]["scope"] = "observed_cycles_only"
        self.assertIsNone(facts(g)["oee"])
        g["shifts"][0]["planned_seconds"] = 0
        self.assertIsNone(facts(g)["coverage"])

    def test_generated_full_shifts(self):
        rng = Random(2711)
        for _ in range(1000):
            work, stop = rng.randint(1, 60000), rng.randint(0, 6000)
            ideal = Fraction(rng.randint(1, 900), 10)
            cavities = rng.randint(1, 8)
            produced = rng.randint(1, 10000)
            good = rng.randint(0, produced)
            start = datetime.fromisoformat("2026-01-01T00:00:00+05:00")
            mid = start + timedelta(seconds=work)
            states = [
                {"state": "RUN", "start": start.isoformat(), "end": mid.isoformat()},
                {
                    "state": "STOP",
                    "start": mid.isoformat(),
                    "end": (mid + timedelta(seconds=stop)).isoformat(),
                },
            ]
            m = facts(
                {
                    "shifts": [
                        {
                            "ideal_cycle_s": float(ideal),
                            "active_cavities": cavities,
                            "planned_seconds": work + stop,
                            "target_good": 1000,
                        }
                    ],
                    "states": states,
                    "quality": [
                        {
                            "produced": produced,
                            "rejected": produced - good,
                            "scope": "whole_shift",
                        }
                    ],
                }
            )
            product = (
                Fraction(work, work + stop)
                * Fraction(produced, work)
                * ideal
                / cavities
                * Fraction(good, produced)
            )
            self.assertEqual(m["oee"], float(product))

    def test_evidence_boundary_and_classification(self):
        g = deepcopy(self.groups["S01"])
        stop = next(s for s in g["states"] if s["state"] == "STOP")
        g["messages"].append(
            {"record_id": "boundary", "time": stop["end"], "message": "Позже"}
        )
        ids = [r["record_id"] for r in evidence(g, stop)]
        self.assertEqual(ids, ["S01-A0", "S01-N0"])
        self.assertEqual(duration(stop), 1800)
        self.assertEqual(assess(evidence(g, stop))["category"], "failure")
        g = self.groups["S10"]
        stop = next(r for r in g["states"] if r["record_id"] == "S10-D2")
        self.assertEqual(assess(evidence(g, stop))["status"], "needs_clarification")

    def test_reject_bad_accounting(self):
        for name, old, new in [
            ("quality", "1440", "1439"),
            ("states", "09:40:00", "09:40:01"),
            ("planned_breaks", "11:50:00", "11:51:00"),
        ]:
            files = batch(DATA / "basic/S01")
            key = name + ".csv"
            files[key] = files[key].replace(old.encode(), new.encode(), 1)
            with self.assertRaises(ValueError):
                parse(files, ["TPA-01"])


if __name__ == "__main__":
    unittest.main()
