import { describe, expect, it } from 'vitest'
import { diffRuns, type RiskRow } from '../src/alerts.js'

const row = (id: number, risk: string, faulty = false): RiskRow => ({
  station_id: id, name: `Well ${id}`, district: 'Ghaziabad', risk_level: risk, latest_mbgl: 18.2,
  forecast_30d_mbgl: 18.9, trend_m_per_year: 1.2, faulty_sensor: faulty, anomaly_share_7d: faulty ? 0.5 : 0,
})

describe('diffRuns', () => {
  it('alerts only when risk goes up to watch or critical', () => {
    const alerts = diffRuns(
      [row(1, 'critical'), row(2, 'watch'), row(3, 'safe'), row(4, 'watch'), row(5, 'unknown')],
      [row(1, 'watch'), row(2, 'safe'), row(3, 'critical'), row(4, 'watch'), row(5, 'safe')],
    )
    expect(alerts.map((a) => [a.stationId, a.severity])).toEqual([[1, 'critical'], [2, 'watch']])
    expect(alerts[0].message).toContain('moved from watch to critical')
  })

  it('treats a station with no previous run as safe', () => {
    expect(diffRuns([row(9, 'critical')], [])).toHaveLength(1)
    expect(diffRuns([row(9, 'safe')], [])).toHaveLength(0)
  })

  it('raises a sensor alert only when a sensor becomes faulty', () => {
    const alerts = diffRuns([row(1, 'safe', true), row(2, 'safe', true)], [row(1, 'safe', false), row(2, 'safe', true)])
    expect(alerts).toEqual([expect.objectContaining({ stationId: 1, kind: 'sensor_fault', severity: 'warning' })])
    expect(alerts[0].message).toContain('50%')
  })
})
