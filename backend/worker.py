import logging
import time

from psycopg.types.json import Jsonb

from .api import stop_for
from .model import assess
from .production import evidence
from .store import connect, migrate


def process():
    with connect() as conn:
        job = conn.execute("""SELECT a.id,a.event,s.payload FROM assessments a JOIN shifts s ON s.id=a.shift_id
                           WHERE a.status='queued' ORDER BY a.id LIMIT 1 FOR UPDATE OF a SKIP LOCKED""").fetchone()
        if not job:
            return False
        try:
            group = job["payload"]
            result = assess(evidence(group, stop_for(group, job["event"])))
            status = "done"
        except Exception:
            logging.getLogger(__name__).exception(
                "Assessment failed for job %s", job["id"]
            )
            result, status = None, "failed"
        conn.execute(
            "UPDATE assessments SET status=%s,result=%s WHERE id=%s",
            (status, Jsonb(result), job["id"]),
        )
        return True


if __name__ == "__main__":
    migrate()
    while True:
        if not process():
            time.sleep(1)
