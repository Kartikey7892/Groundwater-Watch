import { existsSync } from 'node:fs'
import path from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { z } from 'zod'
import { processAlerts, type Notifier } from './alerts.js'
import type { Db } from './db.js'
import { runIngest } from './ingest.js'
import type { DataSource } from './sources/types.js'

export interface AppDeps {
  db: Db
  source: DataSource | null
  adminToken: string
  notify?: Notifier
  webDist?: string
}

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

const RISKS = ['safe', 'watch', 'critical', 'unknown'] as const
const idParam = z.coerce.number().int().positive()

function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value)
  if (!result.success) throw new HttpError(400, result.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '))
  return result.data
}

async function latestRunId(db: Db): Promise<number | null> {
  const res = await db.query<{ id: number | null }>(`SELECT max(id) AS id FROM model_runs WHERE status = 'success'`)
  return res.rows[0].id
}

export function createApp({ db, source, adminToken, notify, webDist }: AppDeps) {
  const app = express()
  app.disable('x-powered-by')
  app.use(express.json({ limit: '100kb' }))

  const requireAdmin = (req: Request, _res: Response, next: NextFunction) => {
    if (!adminToken) return next(new HttpError(503, 'Admin endpoints are disabled. Set ADMIN_TOKEN to enable them.'))
    if (req.get('authorization') !== `Bearer ${adminToken}`) return next(new HttpError(401, 'Invalid or missing admin token.'))
    next()
  }

  app.get('/api/health', async (_req, res) => {
    await db.query('SELECT 1')
    res.json({ status: 'ok' })
  })

  app.get('/api/overview', async (_req, res) => {
    const runId = await latestRunId(db)
    const [counts, ingest, model, risk, alerts] = await Promise.all([
      db.query(`SELECT (SELECT count(*) FROM stations)::int AS stations,
                       (SELECT count(*) FROM readings)::int AS readings,
                       (SELECT count(DISTINCT district) FROM stations)::int AS districts,
                       (SELECT bool_or(source = 'synthetic') FROM stations) AS synthetic,
                       (SELECT max(observed_at) FROM readings) AS latest_reading`),
      db.query(`SELECT id, source, status, started_at, finished_at, rows_inserted, rows_skipped, error
                  FROM ingest_runs ORDER BY id DESC LIMIT 1`),
      db.query(`SELECT id, status, finished_at, metrics FROM model_runs WHERE id = $1`, [runId]),
      db.query(`SELECT risk_level, count(*)::int AS n FROM station_risk WHERE run_id = $1 GROUP BY risk_level`, [runId]),
      db.query(`SELECT count(*)::int AS n FROM alerts WHERE acknowledged_at IS NULL`),
    ])
    const riskCounts = Object.fromEntries(RISKS.map((r) => [r, 0]))
    for (const row of risk.rows) riskCounts[row.risk_level] = row.n
    res.json({
      ...counts.rows[0],
      synthetic: Boolean(counts.rows[0].synthetic),
      last_ingest: ingest.rows[0] ?? null,
      last_model_run: model.rows[0] ?? null,
      risk_counts: riskCounts,
      open_alerts: alerts.rows[0].n,
    })
  })

  app.get('/api/stations', async (req, res) => {
    const q = parse(
      z.object({
        district: z.string().max(80).optional(),
        risk: z.enum(RISKS).optional(),
        q: z.string().max(80).optional(),
      }),
      req.query,
    )
    const runId = await latestRunId(db)
    const params: unknown[] = [runId]
    const where: string[] = []
    if (q.district) { params.push(q.district); where.push(`s.district = $${params.length}`) }
    if (q.risk) { params.push(q.risk); where.push(`COALESCE(r.risk_level, 'unknown') = $${params.length}`) }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(s.name ILIKE $${params.length} OR s.code ILIKE $${params.length})`) }
    const rows = await db.query(
      `SELECT s.id, s.code, s.name, s.state, s.district, s.latitude, s.longitude, s.source,
              COALESCE(r.risk_level, 'unknown') AS risk_level, r.latest_mbgl, r.latest_day, r.trend_m_per_year,
              r.forecast_30d_mbgl, r.faulty_sensor
         FROM stations s LEFT JOIN station_risk r ON r.station_id = s.id AND r.run_id = $1
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY CASE COALESCE(r.risk_level, 'unknown') WHEN 'critical' THEN 0 WHEN 'watch' THEN 1 WHEN 'safe' THEN 2 ELSE 3 END,
                 r.trend_m_per_year DESC NULLS LAST, s.name`,
      params,
    )
    res.json(rows.rows)
  })

  app.get('/api/stations/:id', async (req, res) => {
    const id = parse(idParam, req.params.id)
    const runId = await latestRunId(db)
    const station = await db.query('SELECT * FROM stations WHERE id = $1', [id])
    if (!station.rows[0]) throw new HttpError(404, 'Station not found')
    const [risk, forecasts, summary] = await Promise.all([
      db.query('SELECT * FROM station_risk WHERE run_id = $1 AND station_id = $2', [runId, id]),
      db.query(
        `SELECT horizon_days, target_date, predicted_mbgl, lower_mbgl, upper_mbgl
           FROM forecasts WHERE run_id = $1 AND station_id = $2 ORDER BY horizon_days`,
        [runId, id],
      ),
      db.query('SELECT summary FROM district_summaries WHERE run_id = $1 AND district = $2', [runId, station.rows[0].district]),
    ])
    res.json({
      ...station.rows[0],
      risk: risk.rows[0] ?? null,
      forecasts: forecasts.rows,
      district_summary: summary.rows[0]?.summary ?? null,
    })
  })

  app.get('/api/stations/:id/readings', async (req, res) => {
    const id = parse(idParam, req.params.id)
    const { days } = parse(z.object({ days: z.coerce.number().int().min(7).max(3650).default(365) }), req.query)
    const runId = await latestRunId(db)
    const exists = await db.query('SELECT 1 FROM stations WHERE id = $1', [id])
    if (!exists.rows[0]) throw new HttpError(404, 'Station not found')
    const window = `r.observed_at > (SELECT max(observed_at) FROM readings WHERE station_id = $1) - make_interval(days => $3)`
    const [daily, anomalies] = await Promise.all([
      db.query(
        `SELECT (r.observed_at AT TIME ZONE 'UTC')::date AS day,
                round(avg(r.level_mbgl) FILTER (WHERE a.station_id IS NULL)::numeric, 3)::float8 AS level_mbgl,
                count(a.station_id)::int AS anomalies
           FROM readings r
           LEFT JOIN anomalies a ON a.run_id = $2 AND a.station_id = r.station_id AND a.observed_at = r.observed_at
          WHERE r.station_id = $1 AND ${window}
          GROUP BY 1 ORDER BY 1`,
        [id, runId, days],
      ),
      db.query(
        `SELECT r.observed_at, r.level_mbgl, a.kind, a.score
           FROM anomalies a JOIN readings r ON r.station_id = a.station_id AND r.observed_at = a.observed_at
          WHERE a.run_id = $2 AND a.station_id = $1 AND ${window}
          ORDER BY r.observed_at`,
        [id, runId, days],
      ),
    ])
    res.json({ daily: daily.rows, anomalies: anomalies.rows })
  })

  app.get('/api/districts', async (_req, res) => {
    const runId = await latestRunId(db)
    const rows = await db.query(
      `SELECT s.district, count(*)::int AS stations,
              count(*) FILTER (WHERE r.risk_level = 'critical')::int AS critical,
              count(*) FILTER (WHERE r.risk_level = 'watch')::int AS watch,
              count(*) FILTER (WHERE r.risk_level = 'safe')::int AS safe,
              round(avg(r.latest_mbgl)::numeric, 2)::float8 AS avg_latest_mbgl,
              round(avg(r.trend_m_per_year)::numeric, 2)::float8 AS avg_trend_m_per_year,
              max(d.summary) AS summary, max(d.generated_by) AS summary_source
         FROM stations s
         LEFT JOIN station_risk r ON r.station_id = s.id AND r.run_id = $1
         LEFT JOIN district_summaries d ON d.district = s.district AND d.run_id = $1
        GROUP BY s.district ORDER BY avg(r.trend_m_per_year) DESC NULLS LAST`,
      [runId],
    )
    res.json(rows.rows)
  })

  app.get('/api/rainfall', async (req, res) => {
    const q = parse(z.object({ district: z.string().max(80), days: z.coerce.number().int().min(7).max(3650).default(365) }), req.query)
    const rows = await db.query(
      `SELECT day, mm FROM rainfall_daily
        WHERE district = $1 AND day > (SELECT max(day) FROM rainfall_daily WHERE district = $1) - $2::int
        ORDER BY day`,
      [q.district, q.days],
    )
    res.json(rows.rows)
  })

  app.get('/api/alerts', async (req, res) => {
    const q = parse(
      z.object({ status: z.enum(['open', 'all']).default('open'), limit: z.coerce.number().int().min(1).max(500).default(100) }),
      req.query,
    )
    const rows = await db.query(
      `SELECT a.id, a.station_id, s.name AS station_name, s.district, a.kind, a.severity, a.message,
              a.created_at, a.acknowledged_at
         FROM alerts a JOIN stations s ON s.id = a.station_id
        ${q.status === 'open' ? 'WHERE a.acknowledged_at IS NULL' : ''}
        ORDER BY a.created_at DESC, a.id DESC LIMIT $1`,
      [q.limit],
    )
    res.json(rows.rows)
  })

  app.post('/api/alerts/:id/ack', async (req, res) => {
    const id = parse(idParam, req.params.id)
    const row = await db.query(
      `UPDATE alerts SET acknowledged_at = COALESCE(acknowledged_at, now()) WHERE id = $1 RETURNING id, acknowledged_at`,
      [id],
    )
    if (!row.rows[0]) throw new HttpError(404, 'Alert not found')
    res.json(row.rows[0])
  })

  app.get('/api/runs', async (_req, res) => {
    const [ingest, model] = await Promise.all([
      db.query('SELECT * FROM ingest_runs ORDER BY id DESC LIMIT 20'),
      db.query('SELECT id, ingest_run_id, status, started_at, finished_at, metrics, error FROM model_runs ORDER BY id DESC LIMIT 20'),
    ])
    res.json({ ingest: ingest.rows, model: model.rows })
  })

  app.post('/api/admin/ingest', requireAdmin, async (_req, res) => {
    if (!source) throw new HttpError(409, 'No live data source configured (INGEST_SOURCE=none).')
    res.json(await runIngest(db, source))
  })

  app.post('/api/admin/alerts', requireAdmin, async (_req, res) => {
    res.json({ created: await processAlerts(db, notify) })
  })

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found')))

  if (webDist && existsSync(path.join(webDist, 'index.html'))) {
    app.use(express.static(webDist, { index: false, maxAge: '1h' }))
    app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')))
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message })
    console.error(err)
    res.status(500).json({ error: 'Internal server error' })
  })

  return app
}
