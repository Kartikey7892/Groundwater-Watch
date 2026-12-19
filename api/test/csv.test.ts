import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CsvFormatError, mapColumns, normalizeHeader, parseCsv, parseTimestamp } from '../src/sources/csv.js'

describe('CSV import', () => {
  it('normalises headers and maps aliases', () => {
    expect(normalizeHeader(' Water Level (mbgl) ')).toBe('water_level')
    const mapping = mapColumns(['Station Code', 'Latitude', 'Longitude', 'Data Date', 'currentlevel'])
    expect(mapping).toMatchObject({ code: 'Station Code', date: 'Data Date', level: 'currentlevel' })
  })

  it('explains which columns are missing', () => {
    expect(() => mapColumns(['foo', 'bar'])).toThrow(CsvFormatError)
    expect(() => mapColumns(['station', 'lat', 'lon', 'date'])).toThrow(/level/)
  })

  it('parses Indian date formats as IST and rejects impossible dates', () => {
    expect(parseTimestamp('01-06-2025', '08:00')?.toISOString()).toBe('2025-06-01T02:30:00.000Z')
    expect(parseTimestamp('2025-06-01 14:30')?.toISOString()).toBe('2025-06-01T09:00:00.000Z')
    expect(parseTimestamp('2025-06-01T14:30:00Z')?.toISOString()).toBe('2025-06-01T14:30:00.000Z')
    expect(parseTimestamp('01/06/2025')?.toISOString()).toBe('2025-05-31T18:30:00.000Z')
    expect(parseTimestamp('31-02-2025')).toBeNull()
    expect(parseTimestamp('June 1')).toBeNull()
  })

  it('imports a WRIS-style file, flips negative depths and reports rejected rows', () => {
    const { batch, report } = parseCsv(readFileSync(new URL('./fixtures/wris_style.csv', import.meta.url), 'utf8'))
    expect(report.rows).toBe(6)
    expect(report.accepted).toBe(3)
    expect(report.levelsFlipped).toBe(true)
    expect(report.rejected).toEqual({
      'unparseable date/time': 1,
      'invalid coordinates': 1,
      'missing or non-numeric level': 1,
    })
    expect(batch.stations.map((s) => s.code)).toEqual(['W001', 'W002'])
    expect(batch.stations[0]).toMatchObject({ district: 'Ghaziabad', wellDepthM: 60 })
    expect(batch.stations[1].wellDepthM).toBeNull()
    expect(batch.readings.map((r) => r.levelMbgl)).toEqual([21.4, 21.5, 12.1])
  })

  it('falls back to a slug code and default district', () => {
    const csv = 'name,lat,lon,date,level\nKhoda Well,28.6,77.3,2025-01-01,14.2\n'
    const { batch } = parseCsv(csv, { district: 'Ghaziabad', state: 'Uttar Pradesh' })
    expect(batch.stations[0]).toMatchObject({ code: 'CSV-KHODA-WELL', district: 'Ghaziabad', state: 'Uttar Pradesh' })
  })
})
