"""PostgreSQL reads and writes. The schema is owned by the Node.js API (api/migrations)."""

from __future__ import annotations

import json

import pandas as pd
import psycopg

KEEP_DETAILED_RUNS = 3


def connect(url: str) -> psycopg.Connection:
    return psycopg.connect(url, autocommit=False)


def _frame(conn: psycopg.Connection, sql: str, columns: list[str], params: tuple = ()) -> pd.DataFrame:
    return pd.DataFrame(conn.execute(sql, params).fetchall(), columns=columns)


def load(conn: psycopg.Connection) -> dict[str, pd.DataFrame]:
    return {
        "stations": _frame(
            conn,
            "SELECT id, code, name, district, source, well_depth_m FROM stations",
            ["id", "code", "name", "district", "source", "well_depth_m"],
        ),
        "readings": _frame(
            conn,
            "SELECT station_id, observed_at, level_mbgl FROM readings",
            ["station_id", "observed_at", "level_mbgl"],
        ),
        "rainfall": _frame(conn, "SELECT district, day, mm FROM rainfall_daily", ["district", "day", "mm"]),
        "faults": _frame(
            conn, "SELECT station_id, observed_at, kind FROM synthetic_faults", ["station_id", "observed_at", "kind"]
        ),
    }


def pending_ingest(conn: psycopg.Connection) -> int | None:
    """Latest successful ingest that added rows and has not been modelled yet."""
    row = conn.execute(
        """SELECT max(i.id) FROM ingest_runs i
            WHERE i.status = 'success' AND i.rows_inserted > 0
              AND i.id > COALESCE((SELECT max(ingest_run_id) FROM model_runs WHERE status <> 'failed'), 0)"""
    ).fetchone()
    conn.commit()
    return row[0]


def latest_ingest(conn: psycopg.Connection) -> int | None:
    row = conn.execute("SELECT max(id) FROM ingest_runs WHERE status = 'success'").fetchone()
    conn.commit()
    return row[0]


def start_run(conn: psycopg.Connection, ingest_run_id: int | None) -> int:
    run_id = conn.execute(
        "INSERT INTO model_runs (ingest_run_id) VALUES (%s) RETURNING id", (ingest_run_id,)
    ).fetchone()[0]
    conn.commit()
    return run_id


def fail_run(conn: psycopg.Connection, run_id: int, error: str) -> None:
    conn.rollback()
    conn.execute(
        "UPDATE model_runs SET status = 'failed', finished_at = now(), error = %s WHERE id = %s", (error[:1000], run_id)
    )
    conn.commit()


def save_results(
    conn: psycopg.Connection,
    run_id: int,
    *,
    flags: pd.DataFrame,
    forecasts: pd.DataFrame,
    risk: pd.DataFrame,
    summaries: pd.DataFrame,
    metrics: dict,
) -> None:
    """Write everything for one run in a single transaction, then mark the run successful."""
    with conn.transaction():
        with conn.cursor() as cur:
            with cur.copy("COPY anomalies (run_id, station_id, observed_at, kind, score) FROM STDIN") as copy:
                for r in flags.itertuples(index=False):
                    copy.write_row(
                        (run_id, int(r.station_id), r.observed_at, r.kind, None if pd.isna(r.score) else float(r.score))
                    )
            cur.executemany(
                """INSERT INTO forecasts
                       (run_id, station_id, horizon_days, target_date, predicted_mbgl, lower_mbgl, upper_mbgl)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                [
                    (run_id, r.station_id, r.horizon_days, r.target_date, r.predicted_mbgl, r.lower_mbgl, r.upper_mbgl)
                    for r in forecasts.itertuples(index=False)
                ],
            )
            cur.executemany(
                """INSERT INTO station_risk (run_id, station_id, risk_level, latest_mbgl, latest_day, trend_m_per_year,
                       forecast_30d_mbgl, watch_threshold, critical_threshold, faulty_sensor, anomaly_share_7d, reasons)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                [
                    (
                        run_id,
                        r.station_id,
                        r.risk_level,
                        r.latest_mbgl,
                        r.latest_day,
                        r.trend_m_per_year,
                        r.forecast_30d_mbgl,
                        r.watch_threshold,
                        r.critical_threshold,
                        bool(r.faulty_sensor),
                        r.anomaly_share_7d,
                        json.dumps(r.reasons),
                    )
                    for r in risk.itertuples(index=False)
                ],
            )
            cur.executemany(
                "INSERT INTO district_summaries (run_id, district, summary, generated_by) VALUES (%s, %s, %s, %s)",
                [(run_id, r.district, r.summary, r.generated_by) for r in summaries.itertuples(index=False)],
            )
            cur.execute(
                "UPDATE model_runs SET status = 'success', finished_at = now(), metrics = %s WHERE id = %s",
                (json.dumps(metrics), run_id),
            )
            # Keep anomaly and forecast detail only for recent runs; station_risk is kept for history.
            cur.execute(
                """DELETE FROM anomalies WHERE run_id NOT IN (
                       SELECT id FROM model_runs WHERE status = 'success' ORDER BY id DESC LIMIT %s)""",
                (KEEP_DETAILED_RUNS,),
            )
            cur.execute(
                """DELETE FROM forecasts WHERE run_id NOT IN (
                       SELECT id FROM model_runs WHERE status = 'success' ORDER BY id DESC LIMIT %s)""",
                (KEEP_DETAILED_RUNS,),
            )
