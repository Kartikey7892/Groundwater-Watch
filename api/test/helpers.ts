import { createPool, migrate, type Db } from '../src/db.js'

export const TEST_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://gw:gw@localhost:5432/groundwater_test'

export async function freshDb(): Promise<Db> {
  const db = createPool(TEST_URL)
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')
  await migrate(db)
  return db
}

/** Creates a successful model run with the given per-station risk rows (stands in for the Python worker). */
export async function fakeModelRun(
  db: Db,
  risks: { stationId: number; risk: string; faulty?: boolean; trend?: number }[],
): Promise<number> {
  const run = await db.query<{ id: number }>(
    `INSERT INTO model_runs (status, finished_at, metrics) VALUES ('success', now(), '{"note": "test"}') RETURNING id`,
  )
  const runId = run.rows[0].id
  for (const r of risks) {
    await db.query(
      `INSERT INTO station_risk (run_id, station_id, risk_level, latest_mbgl, trend_m_per_year, forecast_30d_mbgl, faulty_sensor, anomaly_share_7d, reasons)
       VALUES ($1, $2, $3, 15.2, $4, 15.9, $5, $6, '["test"]')`,
      [runId, r.stationId, r.risk, r.trend ?? 0.6, r.faulty ?? false, r.faulty ? 0.4 : 0],
    )
  }
  return runId
}
