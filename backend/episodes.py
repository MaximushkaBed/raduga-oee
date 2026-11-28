"""Continuous runs of observed cycles longer than the shift's mould standard."""

from datetime import timedelta
from fractions import Fraction

from .production import exact_duration, instant


def slowdown_episodes(group):
    shift = group["shifts"][0]
    ideal = Fraction(str(shift["ideal_cycle_s"]))
    cavities = shift["active_cavities"]
    episodes = []
    active = None
    previous_end = None
    for index, cycle in enumerate(group["cycles"]):
        seconds = Fraction(str(cycle["duration_s"]))
        if seconds <= ideal:
            active = None
            continue
        end = instant(cycle["end"])
        start = end - timedelta(microseconds=int(seconds * 1_000_000))
        if active is None or start != previous_end:
            active = {
                "id": len(episodes) + 1,
                "start": start.isoformat(),
                "offset": index,
                "cycle_count": 0,
                "produced": 0,
            }
            episodes.append(active)
        active["end"] = cycle["end"]
        active["cycle_count"] += 1
        active["produced"] += cycle["produced"]
        previous_end = end

    for episode in episodes:
        elapsed = exact_duration(episode)
        loss = elapsed - ideal * episode["cycle_count"]
        episode.update(
            mean_cycle_s=float(elapsed / episode["cycle_count"]),
            ideal_cycle_s=float(ideal),
            lost_seconds=float(loss),
            equivalent_pieces=float(loss * cavities / ideal),
        )
    return episodes
