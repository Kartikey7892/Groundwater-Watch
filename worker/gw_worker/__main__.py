"""Usage:
python -m gw_worker run-once [--force]   model the latest ingest (or always, with --force)
python -m gw_worker loop                 poll for new ingests every POLL_SECONDS
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
import time
import traceback

from . import db, pipeline

log = logging.getLogger("gw_worker")


def run_once(url: str, force: bool = False) -> int | None:
    with db.connect(url) as conn:
        ingest_id = db.pending_ingest(conn)
        if ingest_id is None and not force:
            log.info("No new ingest to model.")
            return None
        if ingest_id is None:
            ingest_id = db.latest_ingest(conn)
        run_id = db.start_run(conn, ingest_id)
        log.info("Model run %s started for ingest run %s", run_id, ingest_id)
        try:
            data = db.load(conn)
            conn.commit()
            result = pipeline.run(data)
            db.save_results(conn, run_id, **result)
        except Exception as exc:
            db.fail_run(conn, run_id, f"{exc}\n{traceback.format_exc()}")
            raise
        m = result["metrics"]
        log.info("Model run %s done: %s", run_id, json.dumps({"risk": m["risk_counts"], "timings": m["timings"]}))
        return run_id


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    parser = argparse.ArgumentParser(prog="gw_worker")
    parser.add_argument("command", choices=["run-once", "loop"])
    parser.add_argument("--force", action="store_true", help="run even if there is no new ingest")
    args = parser.parse_args(argv)
    url = os.getenv("DATABASE_URL", "postgresql://gw:gw@localhost:5432/groundwater")

    if args.command == "run-once":
        run_once(url, args.force)
        return 0
    poll = int(os.getenv("POLL_SECONDS", "60"))
    while True:
        try:
            run_once(url)
        except Exception:
            log.exception("Model run failed; will retry on the next poll")
        time.sleep(poll)


if __name__ == "__main__":
    sys.exit(main())
