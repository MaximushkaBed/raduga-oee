import unittest
from copy import deepcopy

from test_metrics import DATA, batch

from backend.episodes import slowdown_episodes
from backend.production import evidence, parse


class SlowdownAnalysis(unittest.TestCase):
    def test_s01_and_first_observations(self):
        group = parse(batch(DATA / "basic/S01"), ["TPA-01"])[0]
        episodes = slowdown_episodes(group)
        self.assertEqual(len(episodes), 4)
        for ep in episodes:
            self.assertEqual(
                (
                    ep["cycle_count"],
                    ep["mean_cycle_s"],
                    ep["produced"],
                    ep["lost_seconds"],
                    ep["equivalent_pieces"],
                ),
                (60, 40, 120, 600, 40),
            )
            self.assertEqual(evidence(group, ep), [])
        ep = episodes[0]
        self.assertEqual(ep["start"][11:19], "08:43:30")
        self.assertEqual(ep["end"][11:19], "09:23:30")
        self.assertEqual(group["cycles"][ep["offset"]]["cycle_no"], 88)

    def test_gap_and_fractional_standard(self):
        group = {
            "shifts": [{"ideal_cycle_s": "1.25", "active_cavities": 4}],
            "cycles": [],
        }
        for stamp in ("00:00:02", "00:00:04", "00:00:10"):
            group["cycles"].append(
                {"duration_s": 2, "produced": 3, "end": f"2026-01-01T{stamp}+05:00"}
            )
        original = deepcopy(group)
        first, second = slowdown_episodes(group)
        self.assertEqual(
            (first["lost_seconds"], first["equivalent_pieces"], first["produced"]),
            (1.5, 4.8, 6),
        )
        self.assertEqual((second["offset"], second["cycle_count"]), (2, 1))
        self.assertEqual(group, original)
