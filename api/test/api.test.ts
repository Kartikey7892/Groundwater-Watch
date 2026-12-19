import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { processAlerts } from '../src/alerts.js'
import { createApp } from '../src/app.js'
import type { Db } from '../src/db.js'
import { runIngest, writeBatch } from '../src/ingest.js'
import { parseCsv } from '../src/sources/csv.js'
import { syntheticSource } from '../src/sources/synthetic.js'
import { fakeModelRun, freshDb } from './helpers.js'

const START = '2025-11-01T00:00:00Z'
let db: Db
let app: ReturnType<typeof createApp>
const source = syntheticSource(START)

beforeAll(async () => {
  db = await freshDb()
  app = createApp({ db, source, adminToken: 'secret' })
  await runIngest(db, source, new Date('2025-12-01T00:00:00Z'))
})
afterAll(async () => db.end())

describe('ingest', () => {
  it('stores readings, rainfall and fault labels and records the run', async () => {
    const counts = await db.query(`SELECT (SELECT count(*) FROM stations)::int AS s, (SELECT count(*) FROM readings)::int AS r,
      (SELECT count(*) FROM rainfall_daily)::int AS rain, (SELECT count(*) FROM ingest_runs WHERE status = 'success')::int AS runs`)
    expect(counts.rows[0].s).toBe(40)
    expect(counts.rows[0].r).toBeGreaterThan(40 * 30 * 4 * 0.97)
    expect(counts.rows[0].rain).toBe(8 * 31)
    expect(counts.rows[0].runs).toBe(1)
  })

  it('only adds readings that became due since the last run and never duplicates', async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM readings')).rows[0].n
    const again = await runIngest(db, source, new Date('2025-12-01T00:00:00Z'))
    expect(again.inserted).toBe(0)
    const next = await runIngest(db, source, new Date('2025-12-02T00:00:00Z'))
    expect(next.inserted).toBeGreaterThan(140)
    expect(next.inserted).toBeLessThanOrEqual(160)
    const after = (await db.query('SELECT count(*)::int AS n FROM readings')).rows[0].n
    expect(after).toBe(before + next.inserted)
  })

  it('marks the run as failed when the source throws', async () => {
    await expect(
      runIngest(db, { name: 'broken', fetch: async () => { throw new Error('upstream down') } }),
    ).rejects.toThrow('upstream down')
    const run = await db.query(`SELECT status, error FROM ingest_runs WHERE source = 'broken'`)
    expect(run.rows[0]).toEqual({ status: 'failed', error: 'upstream down' })
  })

  it('imports CSV stations alongside synthetic ones', async () => {
    const { batch } = parseCsv('code,lat,lon,date,level\nCSV1,28.6,77.3,2025-01-01,14.2\nCSV1,28.6,77.3,2025-01-02,14.3\n')
    const first = await writeBatch(db, batch, 'csv')
    const second = await writeBatch(db, batch, 'csv')
    expect([first.inserted, second.inserted, second.skipped]).toEqual([2, 0, 2])
  })
})

describe('API', () => {
  let stationId: number

  beforeAll(async () => {
    const ids = (await db.query<{ id: number }>(`SELECT id FROM stations WHERE source = 'synthetic' ORDER BY id LIMIT 3`)).rows
    stationId = ids[0].id
    const runId = await fakeModelRun(db, [
      { stationId: ids[0].id, risk: 'critical', trend: 1.4 },
      { stationId: ids[1].id, risk: 'watch', faulty: true },
      { stationId: ids[2].id, risk: 'safe' },
    ])
    await db.query(
      `INSERT INTO forecasts VALUES ($1, $2, 7, '2025-12-09', 15.4, 15.2, 15.6), ($1, $2, 30, '2025-12-31', 15.9, 15.3, 16.5)`,
      [runId, stationId],
    )
    const reading = await db.query(`SELECT observed_at FROM readings WHERE station_id = $1 ORDER BY observed_at DESC LIMIT 1`, [stationId])
    await db.query(`INSERT INTO anomalies VALUES ($1, $2, $3, 'spike', 9.5)`, [runId, stationId, reading.rows[0].observed_at])
    await db.query(`INSERT INTO district_summaries VALUES ($1, 'Ghaziabad', 'Ghaziabad: 5 wells monitored.', 'template')`, [runId])
  })

  it('reports health and an overview', async () => {
    expect((await request(app).get('/api/health')).body).toEqual({ status: 'ok' })
    const res = await request(app).get('/api/overview')
    expect(res.body).toMatchObject({ stations: 41, districts: 9, synthetic: true, risk_counts: { critical: 1, watch: 1, safe: 1 } })
    expect(res.body.last_model_run.metrics).toEqual({ note: 'test' })
  })

  it('lists stations most at risk first and filters them', async () => {
    const all = await request(app).get('/api/stations')
    expect(all.body).toHaveLength(41)
    expect(all.body[0]).toMatchObject({ id: stationId, risk_level: 'critical' })
    expect(all.body.at(-1).risk_level).toBe('unknown')
    const critical = await request(app).get('/api/stations?risk=critical')
    expect(critical.body.map((s: { id: number }) => s.id)).toEqual([stationId])
    expect((await request(app).get('/api/stations?district=Meerut')).body).toHaveLength(5)
    expect((await request(app).get('/api/stations?q=SYN-0101')).body).toHaveLength(1)
    expect((await request(app).get('/api/stations?risk=terrible')).status).toBe(400)
  })

  it('returns station detail with forecasts and district summary', async () => {
    const res = await request(app).get(`/api/stations/${stationId}`)
    expect(res.body.risk).toMatchObject({ risk_level: 'critical', reasons: ['test'] })
    expect(res.body.forecasts.map((f: { horizon_days: number }) => f.horizon_days)).toEqual([7, 30])
    expect(res.body.district_summary).toBe('Ghaziabad: 5 wells monitored.')
    expect((await request(app).get('/api/stations/99999')).status).toBe(404)
    expect((await request(app).get('/api/stations/abc')).status).toBe(400)
  })

  it('returns daily readings without flagged values, plus the anomalies', async () => {
    const res = await request(app).get(`/api/stations/${stationId}/readings?days=30`)
    expect(res.body.daily.length).toBeGreaterThanOrEqual(30)
    expect(res.body.daily.length).toBeLessThanOrEqual(32)
    expect(res.body.daily.at(-1).anomalies).toBe(1)
    expect(res.body.anomalies).toEqual([expect.objectContaining({ kind: 'spike', score: 9.5 })])
  })

  it('summarises districts and returns rainfall', async () => {
    const districts = await request(app).get('/api/districts')
    expect(districts.body.find((d: { district: string }) => d.district === 'Ghaziabad')).toMatchObject({ stations: 5, critical: 1 })
    const rain = await request(app).get('/api/rainfall?district=Meerut&days=30')
    expect(rain.body).toHaveLength(30)
    expect((await request(app).get('/api/rainfall')).status).toBe(400)
  })

  it('creates alerts once per run, lists them and acknowledges them', async () => {
    expect(await processAlerts(db)).toBe(3)
    expect(await processAlerts(db)).toBe(0)
    const open = await request(app).get('/api/alerts')
    expect(open.body.map((a: { kind: string }) => a.kind).sort()).toEqual(['risk_escalated', 'risk_escalated', 'sensor_fault'])
    const ack = await request(app).post(`/api/alerts/${open.body[0].id}/ack`)
    expect(ack.body.acknowledged_at).toBeTruthy()
    expect((await request(app).get('/api/alerts')).body).toHaveLength(2)
    expect((await request(app).get('/api/alerts?status=all')).body).toHaveLength(3)
    expect((await request(app).post('/api/alerts/99999/ack')).status).toBe(404)
  })

  it('does not alert again when risk stays the same in the next run', async () => {
    const ids = (await db.query<{ id: number }>(`SELECT id FROM stations WHERE source = 'synthetic' ORDER BY id LIMIT 2`)).rows
    await fakeModelRun(db, [{ stationId: ids[0].id, risk: 'critical' }, { stationId: ids[1].id, risk: 'critical', faulty: true }])
    expect(await processAlerts(db)).toBe(1)
  })

  it('protects admin endpoints with a token', async () => {
    expect((await request(app).post('/api/admin/ingest')).status).toBe(401)
    const ok = await request(app).post('/api/admin/ingest').set('Authorization', 'Bearer secret')
    expect(ok.status).toBe(200)
    expect(ok.body.source).toBe('synthetic')
    const disabled = createApp({ db, source, adminToken: '' })
    expect((await request(disabled).post('/api/admin/alerts')).status).toBe(503)
  })

  it('returns JSON 404 for unknown API routes', async () => {
    const res = await request(app).get('/api/nope')
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('Not found')
  })
})
