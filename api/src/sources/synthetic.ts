/**
 * Deterministic synthetic DWLR telemetry for 40 wells in 8 western Uttar Pradesh districts.
 *
 * Every value is a pure function of (station, timestamp), so fetching the same window twice
 * gives identical rows and the hourly "live" ingest simply asks for readings that have become
 * due since the last run. The data is synthetic: it imitates the shape of real groundwater
 * behaviour (long-term decline, pre-monsoon pumping, monsoon recharge with a lag, sensor noise
 * and sensor faults) but it is not real measurement data.
 */
import type { DataSource, FaultInput, IngestBatch, RainfallInput, ReadingInput, StationInput } from './types.js'

const STEP_MS = 6 * 3600 * 1000
const DAY_MS = 24 * 3600 * 1000
const RECHARGE_MEMORY_DAYS = 75

interface DistrictProfile {
  name: string
  lat: number
  lon: number
  baseDepth: number
  trend: number
}

export const DISTRICTS: DistrictProfile[] = [
  { name: 'Ghaziabad', lat: 28.67, lon: 77.44, baseDepth: 18, trend: 1.1 },
  { name: 'Gautam Buddh Nagar', lat: 28.54, lon: 77.39, baseDepth: 15, trend: 0.9 },
  { name: 'Meerut', lat: 28.98, lon: 77.71, baseDepth: 14, trend: 0.7 },
  { name: 'Hapur', lat: 28.73, lon: 77.78, baseDepth: 12, trend: 0.5 },
  { name: 'Aligarh', lat: 27.88, lon: 78.08, baseDepth: 11, trend: 0.35 },
  { name: 'Baghpat', lat: 28.95, lon: 77.22, baseDepth: 10, trend: 0.4 },
  { name: 'Bulandshahr', lat: 28.41, lon: 77.85, baseDepth: 9, trend: 0.25 },
  { name: 'Muzaffarnagar', lat: 29.47, lon: 77.7, baseDepth: 8, trend: 0.15 },
]
const STATIONS_PER_DISTRICT = 5

/** cyrb53-style string hash mapped to [0, 1). */
export function rand(...parts: (string | number)[]): number {
  const str = parts.join('|')
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return ((2097151 & h2) * 4294967296 + (h1 >>> 0)) / 9007199254740992
}

function gaussian(...parts: (string | number)[]): number {
  const u = Math.max(rand(...parts, 'u'), 1e-12)
  const v = rand(...parts, 'v')
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

function dayOfYear(date: Date): number {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1)
  return Math.floor((date.getTime() - start) / DAY_MS) + 1
}

export function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

interface StationModel extends StationInput {
  base: number
  trend: number
  pumping: number
  recharge: number
  noiseSd: number
  dailyDrawdown: number
}

export function buildStations(): StationModel[] {
  const stations: StationModel[] = []
  DISTRICTS.forEach((d, di) => {
    for (let i = 1; i <= STATIONS_PER_DISTRICT; i++) {
      const code = `SYN-${String(di + 1).padStart(2, '0')}${String(i).padStart(2, '0')}`
      const base = d.baseDepth + (rand(code, 'base') * 6 - 3)
      stations.push({
        code,
        name: `${d.name} Well ${i}`,
        state: 'Uttar Pradesh',
        district: d.name,
        latitude: Number((d.lat + (rand(code, 'lat') - 0.5) * 0.25).toFixed(4)),
        longitude: Number((d.lon + (rand(code, 'lon') - 0.5) * 0.25).toFixed(4)),
        wellDepthM: Math.round(base + 35),
        base,
        trend: d.trend * (0.5 + rand(code, 'trend')),
        pumping: 0.8 + rand(code, 'pump') * 1.2,
        recharge: 0.004 + rand(code, 'recharge') * 0.004,
        noiseSd: 0.03 + rand(code, 'noise-sd') * 0.05,
        // Wells near irrigation pumps read deeper during daytime pumping hours.
        dailyDrawdown: rand(code, 'pumped') < 0.3 ? 0.1 + rand(code, 'drawdown') * 0.5 : 0,
      })
    }
  })
  return stations
}

export function rainfallMm(district: string, day: Date): number {
  const doy = dayOfYear(day)
  const key = isoDay(day)
  const yearFactor = 0.55 + rand(district, day.getUTCFullYear(), 'year') * 0.9
  const monsoon = doy >= 165 && doy <= 280
  const chance = monsoon ? 0.45 : 0.04
  if (rand(district, key, 'wet') >= chance) return 0
  const mean = monsoon ? 14 * yearFactor * (0.6 + 0.8 * Math.sin((Math.PI * (doy - 165)) / 115)) : 5
  return Number((-Math.log(Math.max(rand(district, key, 'amt'), 1e-9)) * mean).toFixed(1))
}

/** Clean (fault-free, noise-free) daily depth series for one station, starting at `start`. */
function dailyDepths(station: StationModel, start: Date, days: number): number[] {
  const decay = Math.exp(-1 / RECHARGE_MEMORY_DAYS)
  const out: number[] = []
  let memory = 220
  for (let i = 0; i < days; i++) {
    const day = new Date(start.getTime() + i * DAY_MS)
    memory = memory * decay + rainfallMm(station.district, day)
    const years = i / 365.25
    const pump = station.pumping * Math.cos((2 * Math.PI * (dayOfYear(day) - 160)) / 365)
    out.push(Math.max(0.5, station.base + station.trend * years + pump - station.recharge * (memory - 220)))
  }
  return out
}

function stuckEpisodeStart(code: string, index: number): number | null {
  const week = Math.floor(index / 28)
  for (const w of [week, week - 1]) {
    if (w < 0 || rand(code, w, 'stuck') >= 0.025) continue
    const start = w * 28 + Math.floor(rand(code, w, 'stuck-at') * 28)
    const length = 8 + Math.floor(rand(code, w, 'stuck-len') * 20)
    if (index > start && index <= start + length) return start
  }
  return null
}

export function generate(startIso: string, since: Date | null, until: Date): IngestBatch {
  const start = new Date(startIso)
  const stations = buildStations()
  const firstIndex = since ? Math.floor((since.getTime() - start.getTime()) / STEP_MS) + 1 : 0
  const lastIndex = Math.floor((until.getTime() - start.getTime()) / STEP_MS)
  const batch: IngestBatch = {
    stations: stations.map(({ code, name, state, district, latitude, longitude, wellDepthM }) => ({
      code, name, state, district, latitude, longitude, wellDepthM,
    })),
    readings: [],
    rainfall: [],
    faults: [],
  }
  if (lastIndex < Math.max(firstIndex, 0)) return batch

  const totalDays = Math.floor((lastIndex * STEP_MS) / DAY_MS) + 1
  const readings: ReadingInput[] = batch.readings
  const faults: FaultInput[] = batch.faults

  for (const station of stations) {
    const daily = dailyDepths(station, start, totalDays)
    const valueAt = (index: number) => {
      const day = Math.floor((index * STEP_MS) / DAY_MS)
      const hourUtc = ((index % 4) * 6) as 0 | 6 | 12 | 18
      const pumping = hourUtc === 6 || hourUtc === 12 ? station.dailyDrawdown * (0.7 + 0.3 * rand(station.code, index, 'pump')) : 0
      return daily[day] + pumping + station.noiseSd * gaussian(station.code, index, 'noise')
    }
    for (let index = Math.max(firstIndex, 0); index <= lastIndex; index++) {
      const code = station.code
      if (rand(code, index, 'missing') < 0.01) continue
      const observedAt = new Date(start.getTime() + index * STEP_MS)
      let level = valueAt(index)
      const stuckFrom = stuckEpisodeStart(code, index)
      if (stuckFrom !== null) {
        level = valueAt(stuckFrom)
        faults.push({ code, observedAt, kind: 'stuck' })
      } else if (rand(code, index, 'dropout') < 0.0015) {
        level = 0
        faults.push({ code, observedAt, kind: 'dropout' })
      } else if (rand(code, index, 'spike') < 0.003) {
        const sign = rand(code, index, 'sign') < 0.5 ? -1 : 1
        level = Math.max(0.1, level + sign * (0.3 + rand(code, index, 'size') * 3.7))
        faults.push({ code, observedAt, kind: 'spike' })
      }
      readings.push({ code, observedAt, levelMbgl: Number(level.toFixed(3)) })
    }
  }

  const firstDay = Math.floor((Math.max(firstIndex, 0) * STEP_MS) / DAY_MS)
  const rainfall: RainfallInput[] = batch.rainfall
  for (const district of DISTRICTS) {
    for (let d = firstDay; d < totalDays; d++) {
      const day = new Date(start.getTime() + d * DAY_MS)
      rainfall.push({ district: district.name, day: isoDay(day), mm: rainfallMm(district.name, day) })
    }
  }
  return batch
}

export function syntheticSource(startIso: string): DataSource {
  return {
    name: 'synthetic',
    fetch: async (since, until) => generate(startIso, since, until),
  }
}
