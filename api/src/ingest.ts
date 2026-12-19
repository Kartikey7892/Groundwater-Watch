import type { Db } from './db.js'
import type { DataSource, IngestBatch } from './sources/types.js'

const CHUNK = 20000

export interface IngestResult {
  runId: number
  source: string
  inserted: number
  skipped: number
  stations: number
}

async function upsertStations(db: Db, batch: IngestBatch, source: string): Promise<Map<string, number>> {
  const s = batch.stations
  if (s.length) {
    await db.query(
      `INSERT INTO stations (code, name, state, district, latitude, longitude, well_depth_m, source)
       SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::float8[], $8::text[])
       ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, state = EXCLUDED.state, district = EXCLUDED.district,
         latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude,
         well_depth_m = COALESCE(EXCLUDED.well_depth_m, stations.well_depth_m)`,
      [
        s.map((x) => x.code), s.map((x) => x.name), s.map((x) => x.state), s.map((x) => x.district),
        s.map((x) => x.latitude), s.map((x) => x.longitude), s.map((x) => x.wellDepthM), s.map(() => source),
      ],
    )
  }
  const codes = [...new Set([...s.map((x) => x.code), ...batch.readings.map((r) => r.code)])]
  const rows = await db.query<{ id: number; code: string }>('SELECT id, code FROM stations WHERE code = ANY($1)', [codes])
  return new Map(rows.rows.map((r) => [r.code, r.id]))
}

/** Writes one batch idempotently: re-ingesting the same rows changes nothing. */
export async function writeBatch(db: Db, batch: IngestBatch, source: string): Promise<{ inserted: number; skipped: number }> {
  const ids = await upsertStations(db, batch, source)
  const unknown = batch.readings.filter((r) => !ids.has(r.code))
  if (unknown.length) throw new Error(`Readings reference unknown station codes: ${[...new Set(unknown.map((r) => r.code))].slice(0, 5).join(', ')}`)

  let inserted = 0
  for (let i = 0; i < batch.readings.length; i += CHUNK) {
    const part = batch.readings.slice(i, i + CHUNK)
    const res = await db.query(
      `INSERT INTO readings (station_id, observed_at, level_mbgl)
       SELECT * FROM unnest($1::int[], $2::timestamptz[], $3::float8[])
       ON CONFLICT (station_id, observed_at) DO NOTHING`,
      [part.map((r) => ids.get(r.code)), part.map((r) => r.observedAt.toISOString()), part.map((r) => r.levelMbgl)],
    )
    inserted += res.rowCount ?? 0
  }
  for (let i = 0; i < batch.rainfall.length; i += CHUNK) {
    const part = batch.rainfall.slice(i, i + CHUNK)
    await db.query(
      `INSERT INTO rainfall_daily (district, day, mm)
       SELECT * FROM unnest($1::text[], $2::date[], $3::float8[])
       ON CONFLICT (district, day) DO UPDATE SET mm = EXCLUDED.mm`,
      [part.map((r) => r.district), part.map((r) => r.day), part.map((r) => r.mm)],
    )
  }
  for (let i = 0; i < batch.faults.length; i += CHUNK) {
    const part = batch.faults.slice(i, i + CHUNK)
    await db.query(
      `INSERT INTO synthetic_faults (station_id, observed_at, kind)
       SELECT * FROM unnest($1::int[], $2::timestamptz[], $3::text[]) ON CONFLICT DO NOTHING`,
      [part.map((f) => ids.get(f.code)), part.map((f) => f.observedAt.toISOString()), part.map((f) => f.kind)],
    )
  }
  return { inserted, skipped: batch.readings.length - inserted }
}

/** Fetches everything new from a source since the latest stored reading and records an ingest run. */
export async function runIngest(db: Db, source: DataSource, until: Date = new Date()): Promise<IngestResult> {
  const run = await db.query<{ id: number }>('INSERT INTO ingest_runs (source) VALUES ($1) RETURNING id', [source.name])
  const runId = run.rows[0].id
  try {
    const latest = await db.query<{ max: Date | null }>(
      `SELECT max(r.observed_at) AS max FROM readings r JOIN stations s ON s.id = r.station_id WHERE s.source = $1`,
      [source.name],
    )
    const batch = await source.fetch(latest.rows[0].max, until)
    const { inserted, skipped } = await writeBatch(db, batch, source.name)
    await db.query(
      `UPDATE ingest_runs SET status = 'success', finished_at = now(), rows_inserted = $2, rows_skipped = $3 WHERE id = $1`,
      [runId, inserted, skipped],
    )
    return { runId, source: source.name, inserted, skipped, stations: batch.stations.length }
  } catch (err) {
    await db.query(`UPDATE ingest_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`, [
      runId,
      String(err instanceof Error ? err.message : err).slice(0, 1000),
    ])
    throw err
  }
}
