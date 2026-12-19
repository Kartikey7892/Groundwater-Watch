import type { Db } from './db.js'

export const RISK_RANK: Record<string, number> = { unknown: -1, safe: 0, watch: 1, critical: 2 }

export interface RiskRow {
  station_id: number
  name: string
  district: string
  risk_level: string
  latest_mbgl: number | null
  forecast_30d_mbgl: number | null
  trend_m_per_year: number | null
  faulty_sensor: boolean
  anomaly_share_7d: number
}

export interface NewAlert {
  stationId: number
  kind: 'risk_escalated' | 'sensor_fault'
  severity: 'watch' | 'critical' | 'warning'
  message: string
}

const fmt = (v: number | null, digits = 1) => (v === null || v === undefined ? 'n/a' : v.toFixed(digits))

/** Pure comparison of two model runs. A station missing from the previous run counts as "safe". */
export function diffRuns(current: RiskRow[], previous: RiskRow[]): NewAlert[] {
  const before = new Map(previous.map((r) => [r.station_id, r]))
  const alerts: NewAlert[] = []
  for (const row of current) {
    const prev = before.get(row.station_id)
    const prevLevel = prev?.risk_level ?? 'safe'
    const rank = RISK_RANK[row.risk_level] ?? -1
    if (rank >= 1 && rank > (RISK_RANK[prevLevel] ?? 0)) {
      alerts.push({
        stationId: row.station_id,
        kind: 'risk_escalated',
        severity: row.risk_level as 'watch' | 'critical',
        message:
          `${row.name} (${row.district}) moved from ${prevLevel} to ${row.risk_level}: water is ${fmt(row.latest_mbgl)} m below ground, ` +
          `forecast ${fmt(row.forecast_30d_mbgl)} m in 30 days, trend ${fmt(row.trend_m_per_year, 2)} m/year deeper.`,
      })
    }
    if (row.faulty_sensor && !prev?.faulty_sensor) {
      alerts.push({
        stationId: row.station_id,
        kind: 'sensor_fault',
        severity: 'warning',
        message: `${row.name} (${row.district}) sensor looks faulty: ${Math.round(row.anomaly_share_7d * 100)}% of readings in the last 7 days were flagged. Schedule a field check.`,
      })
    }
  }
  return alerts
}

async function riskRows(db: Db, runId: number): Promise<RiskRow[]> {
  const res = await db.query<RiskRow>(
    `SELECT r.station_id, s.name, s.district, r.risk_level, r.latest_mbgl, r.forecast_30d_mbgl,
            r.trend_m_per_year, r.faulty_sensor, r.anomaly_share_7d
       FROM station_risk r JOIN stations s ON s.id = r.station_id WHERE r.run_id = $1`,
    [runId],
  )
  return res.rows
}

export type Notifier = (alerts: (NewAlert & { id: number })[]) => Promise<void>

export function webhookNotifier(url: string): Notifier {
  return async (alerts) => {
    if (!url || !alerts.length) return
    const text = alerts.map((a) => `[${a.severity.toUpperCase()}] ${a.message}`).join('\n')
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, content: text, alerts }),
    })
    if (!response.ok) throw new Error(`Webhook returned ${response.status}`)
  }
}

/** Turns every finished, unprocessed model run into alerts. Safe to run repeatedly. */
export async function processAlerts(db: Db, notify: Notifier = async () => {}): Promise<number> {
  const runs = await db.query<{ id: number }>(
    `SELECT id FROM model_runs WHERE status = 'success' AND NOT alerts_processed ORDER BY id`,
  )
  let created = 0
  for (const { id } of runs.rows) {
    const prev = await db.query<{ id: number }>(
      `SELECT max(id) AS id FROM model_runs WHERE status = 'success' AND id < $1`,
      [id],
    )
    const previous = prev.rows[0]?.id ? await riskRows(db, prev.rows[0].id) : []
    const alerts = diffRuns(await riskRows(db, id), previous)
    const inserted: (NewAlert & { id: number })[] = []
    for (const a of alerts) {
      const res = await db.query<{ id: number }>(
        `INSERT INTO alerts (station_id, run_id, kind, severity, message) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (station_id, run_id, kind) DO NOTHING RETURNING id`,
        [a.stationId, id, a.kind, a.severity, a.message],
      )
      if (res.rows[0]) inserted.push({ ...a, id: res.rows[0].id })
    }
    await db.query('UPDATE model_runs SET alerts_processed = true WHERE id = $1', [id])
    created += inserted.length
    try {
      await notify(inserted)
    } catch (err) {
      console.error('alert notification failed:', err instanceof Error ? err.message : err)
    }
  }
  return created
}
