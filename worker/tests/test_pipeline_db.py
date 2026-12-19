"""End-to-end test against PostgreSQL. Needs the schema from api/migrations; skipped without TEST_DATABASE_URL."""

import os
from pathlib import Path

import pytest

from gw_worker import db
from gw_worker.__main__ import run_once

from .conftest import make_station

URL = os.getenv("TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(not URL, reason="TEST_DATABASE_URL not set")
SCHEMA = Path(__file__).resolve().parents[2] / "api" / "migrations" / "001_init.sql"


@pytest.fixture
def conn():
    with db.connect(URL) as c:
        c.execute("DROP SCHEMA public CASCADE")
        c.execute("CREATE SCHEMA public")
        c.execute(SCHEMA.read_text())
        for i in range(1, 4):
            c.execute(
                "INSERT INTO stations (code, name, state, district, latitude, longitude, well_depth_m, source) "
                "VALUES (%s, %s, 'UP', 'Alpha', 28.6, 77.4, 60, 'synthetic')",
                (f"T{i}", f"Well {i}"),
            )
            readings = make_station(i, days=750, trend=0.6 * i, seed=i)
            with c.cursor().copy("COPY readings (station_id, observed_at, level_mbgl) FROM STDIN") as copy:
                for r in readings.itertuples(index=False):
                    copy.write_row((i, r.observed_at, float(r.level_mbgl)))
        c.execute("INSERT INTO ingest_runs (source, status, rows_inserted) VALUES ('synthetic', 'success', 9000)")
        c.commit()
        yield c


def test_run_once_writes_all_outputs_and_is_skipped_when_nothing_new(conn):
    run_id = run_once(URL)
    assert run_id is not None
    status, metrics = conn.execute("SELECT status, metrics FROM model_runs WHERE id = %s", (run_id,)).fetchone()
    assert status == "success"
    assert set(metrics["forecast_backtest"]) == {"7d", "14d", "30d"}
    assert conn.execute("SELECT count(*) FROM station_risk WHERE run_id = %s", (run_id,)).fetchone()[0] == 3
    assert conn.execute("SELECT count(*) FROM forecasts WHERE run_id = %s", (run_id,)).fetchone()[0] == 9
    assert conn.execute("SELECT count(*) FROM district_summaries WHERE run_id = %s", (run_id,)).fetchone()[0] == 1
    levels = dict(
        conn.execute("SELECT station_id, risk_level FROM station_risk WHERE run_id = %s", (run_id,)).fetchall()
    )
    assert levels[3] == "critical"
    conn.commit()
    assert run_once(URL) is None


def test_failed_run_is_recorded(conn, monkeypatch):
    import gw_worker.pipeline as pipeline

    def boom(data):
        raise RuntimeError("model exploded")

    monkeypatch.setattr(pipeline, "run", boom)
    with pytest.raises(RuntimeError):
        run_once(URL, force=True)
    status, error = conn.execute("SELECT status, error FROM model_runs ORDER BY id DESC LIMIT 1").fetchone()
    assert status == "failed" and "model exploded" in error
