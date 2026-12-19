import { describe, expect, it } from 'vitest'
import { buildStations, DISTRICTS, generate, rainfallMm, rand } from '../src/sources/synthetic.js'

const START = '2024-01-01T00:00:00Z'

describe('synthetic source', () => {
  it('builds 5 stations in each of 8 districts with unique codes', () => {
    const stations = buildStations()
    expect(stations).toHaveLength(40)
    expect(new Set(stations.map((s) => s.code)).size).toBe(40)
    expect(new Set(stations.map((s) => s.district))).toEqual(new Set(DISTRICTS.map((d) => d.name)))
  })

  it('is deterministic: the same window gives identical readings', () => {
    const until = new Date('2024-03-01T00:00:00Z')
    expect(generate(START, null, until)).toEqual(generate(START, null, until))
    expect(rand('a', 1)).toBe(rand('a', 1))
    expect(rand('a', 1)).not.toBe(rand('a', 2))
  })

  it('incremental fetches add up to one full fetch', () => {
    const mid = new Date('2024-02-01T00:00:00Z')
    const end = new Date('2024-03-01T00:00:00Z')
    const full = generate(START, null, end).readings
    const parts = [...generate(START, null, mid).readings, ...generate(START, mid, end).readings]
    const key = (r: { code: string; observedAt: Date }) => `${r.code}@${r.observedAt.toISOString()}`
    expect(new Set(parts.map(key))).toEqual(new Set(full.map(key)))
  })

  it('returns no readings when nothing new is due', () => {
    const t = new Date('2024-02-01T06:00:00Z')
    expect(generate(START, t, new Date('2024-02-01T07:00:00Z')).readings).toHaveLength(0)
  })

  it('produces 6-hourly readings with about 1% missing and labelled faults', () => {
    const batch = generate(START, null, new Date('2024-12-31T18:00:00Z'))
    const expected = 40 * 366 * 4
    expect(batch.readings.length).toBeGreaterThan(expected * 0.97)
    expect(batch.readings.length).toBeLessThan(expected)
    const kinds = new Set(batch.faults.map((f) => f.kind))
    expect(kinds).toEqual(new Set(['spike', 'stuck', 'dropout']))
    expect(batch.readings.every((r) => r.levelMbgl >= 0)).toBe(true)
  })

  it('rains mostly in the monsoon', () => {
    let monsoon = 0
    let dry = 0
    for (let d = 0; d < 365; d++) {
      const day = new Date(Date.UTC(2025, 0, 1 + d))
      const mm = rainfallMm('Meerut', day)
      if (day.getUTCMonth() >= 5 && day.getUTCMonth() <= 8) monsoon += mm
      else dry += mm
    }
    expect(monsoon).toBeGreaterThan(dry * 3)
  })

  it('shows a deeper water table before the monsoon than after it', () => {
    const batch = generate(START, null, new Date('2025-12-31T00:00:00Z'))
    const level = (iso: string) =>
      batch.readings.filter((r) => r.code === 'SYN-0101' && r.observedAt.toISOString().startsWith(iso)).map((r) => r.levelMbgl)
    const june = Math.max(...level('2025-06-1'))
    const october = Math.min(...level('2025-10-2'))
    expect(june).toBeGreaterThan(october + 1)
  })
})
