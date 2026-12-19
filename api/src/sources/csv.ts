/**
 * Imports a groundwater CSV (for example a station download from India WRIS) into the same batch
 * format the synthetic source produces.
 *
 * Exported files differ in column names, so headers are matched against a list of aliases.
 * The aliases below are guesses at common export formats: if an import reports a missing
 * column, add the file's header name to the matching list.
 */
import { parse } from 'csv-parse/sync'
import type { IngestBatch, ReadingInput, StationInput } from './types.js'

export const ALIASES: Record<string, string[]> = {
  code: ['station_code', 'stationcode', 'station_id', 'well_id', 'wellid', 'site_code', 'code', 'id'],
  name: ['station_name', 'station', 'site_name', 'well_name', 'location', 'village', 'name'],
  state: ['state', 'state_name'],
  district: ['district', 'district_name'],
  latitude: ['latitude', 'lat', 'y'],
  longitude: ['longitude', 'lon', 'long', 'lng', 'x'],
  wellDepth: ['well_depth', 'depth_of_well', 'well_depth_m', 'welldepth'],
  date: ['date', 'data_date', 'observation_date', 'datetime', 'date_time', 'timestamp', 'observed_at'],
  time: ['time', 'time_of_data_taken', 'observation_time'],
  level: [
    'water_level', 'level', 'currentlevel', 'current_level', 'depth_to_water_level', 'depth_to_water',
    'dtw', 'level_mbgl', 'water_level_mbgl', 'gw_level', 'groundwater_level', 'data_value', 'value',
  ],
}
const REQUIRED = ['latitude', 'longitude', 'date', 'level'] as const

export interface CsvReport {
  rows: number
  accepted: number
  rejected: Record<string, number>
  columns: Record<string, string>
  levelsFlipped: boolean
}

export class CsvFormatError extends Error {}

export function normalizeHeader(header: string): string {
  return header.trim().toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

export function mapColumns(headers: string[]): Record<string, string> {
  const normalized = new Map(headers.map((h) => [normalizeHeader(h), h]))
  const mapping: Record<string, string> = {}
  for (const [field, aliases] of Object.entries(ALIASES)) {
    const hit = aliases.find((a) => normalized.has(a))
    if (hit) mapping[field] = normalized.get(hit)!
  }
  const missing = REQUIRED.filter((f) => !mapping[f])
  if (!mapping.code && !mapping.name) missing.push('code' as never)
  if (missing.length) {
    throw new CsvFormatError(
      `Could not find column(s) for: ${missing.join(', ')}. Headers in file: ${headers.join(', ')}. ` +
        'Add the header names to ALIASES in api/src/sources/csv.ts.',
    )
  }
  return mapping
}

const IST_OFFSET = '+05:30'

/** Parses common Indian date formats. Values without a timezone are treated as IST. */
export function parseTimestamp(dateText: string, timeText = ''): Date | null {
  let date = dateText.trim()
  let time = timeText.trim()
  const split = date.match(/^(\S+)[ T](\d{1,2}:\d{2}(?::\d{2})?)(.*)$/)
  if (split && !time) {
    date = split[1]
    time = split[2] + split[3]
  }
  let y: string, m: string, d: string
  let match = date.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/)
  if (match) [, y, m, d] = match
  else if ((match = date.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [, d, m, y] = match
  else return null
  const check = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)))
  if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() !== Number(m) - 1 || check.getUTCDate() !== Number(d)) return null
  const t = time.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(Z|[+-]\d{2}:?\d{2})?$/i)
  if (time && !t) return null
  const hh = t ? t[1].padStart(2, '0') : '00'
  const mm = t ? t[2] : '00'
  const ss = t?.[3] ?? '00'
  const zone = t?.[4] ? (t[4].toUpperCase() === 'Z' ? 'Z' : t[4].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2')) : IST_OFFSET
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh}:${mm}:${ss}${zone}`
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

function slug(text: string): string {
  return text.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
}

export function parseCsv(text: string, defaults: { state?: string; district?: string } = {}): { batch: IngestBatch; report: CsvReport } {
  const records = parse(text, { columns: true, skip_empty_lines: true, trim: true, bom: true }) as Record<string, string>[]
  if (!records.length) throw new CsvFormatError('The CSV file has no data rows.')
  const columns = mapColumns(Object.keys(records[0]))
  const report: CsvReport = { rows: records.length, accepted: 0, rejected: {}, columns, levelsFlipped: false }
  const reject = (reason: string) => (report.rejected[reason] = (report.rejected[reason] ?? 0) + 1)

  const get = (row: Record<string, string>, field: string) => (columns[field] ? (row[columns[field]] ?? '').trim() : '')
  const stations = new Map<string, StationInput>()
  const readings: ReadingInput[] = []

  for (const row of records) {
    const lat = Number(get(row, 'latitude'))
    const lon = Number(get(row, 'longitude'))
    const levelText = get(row, 'level')
    const level = Number(levelText)
    const observedAt = parseTimestamp(get(row, 'date'), get(row, 'time'))
    const name = get(row, 'name')
    const code = get(row, 'code') || (name ? `CSV-${slug(name)}` : '')
    if (!code) { reject('missing station code/name'); continue }
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) {
      reject('invalid coordinates'); continue
    }
    if (!levelText || !Number.isFinite(level)) { reject('missing or non-numeric level'); continue }
    if (!observedAt) { reject('unparseable date/time'); continue }
    if (!stations.has(code)) {
      const depth = Number(get(row, 'wellDepth'))
      stations.set(code, {
        code,
        name: name || code,
        state: get(row, 'state') || defaults.state || 'Unknown',
        district: get(row, 'district') || defaults.district || 'Unknown',
        latitude: lat,
        longitude: lon,
        wellDepthM: Number.isFinite(depth) && depth > 0 ? depth : null,
      })
    }
    readings.push({ code, observedAt, levelMbgl: level })
  }

  // Some exports store depth below ground as a negative number. Store depth as a positive value.
  const negative = readings.filter((r) => r.levelMbgl < 0).length
  if (readings.length && negative / readings.length > 0.9) {
    report.levelsFlipped = true
    for (const r of readings) r.levelMbgl = Math.abs(r.levelMbgl)
  }
  const kept = readings.filter((r) => {
    if (r.levelMbgl < 0 || r.levelMbgl > 500) { reject('level outside 0-500 m'); return false }
    return true
  })
  report.accepted = kept.length
  return { batch: { stations: [...stations.values()], readings: kept, rainfall: [], faults: [] }, report }
}
