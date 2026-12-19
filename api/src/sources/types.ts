export interface StationInput {
  code: string
  name: string
  state: string
  district: string
  latitude: number
  longitude: number
  wellDepthM: number | null
}

export interface ReadingInput {
  code: string
  observedAt: Date
  levelMbgl: number
}

export interface RainfallInput {
  district: string
  day: string
  mm: number
}

export interface FaultInput {
  code: string
  observedAt: Date
  kind: 'spike' | 'stuck' | 'dropout'
}

export interface IngestBatch {
  stations: StationInput[]
  readings: ReadingInput[]
  rainfall: RainfallInput[]
  faults: FaultInput[]
}

export interface DataSource {
  name: string
  /** Return everything observed after `since` (exclusive) and up to `until` (inclusive). */
  fetch(since: Date | null, until: Date): Promise<IngestBatch>
}
