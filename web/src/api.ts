import type { Alert, District, Overview, Readings, StationDetail, StationSummary } from './types'

async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new Error(typeof body.error === 'string' ? body.error : `Request failed (${response.status})`)
  }
  return response.json() as Promise<T>
}

export const api = {
  overview: () => get<Overview>('/api/overview'),
  stations: () => get<StationSummary[]>('/api/stations'),
  station: (id: number) => get<StationDetail>(`/api/stations/${id}`),
  readings: (id: number, days: number) => get<Readings>(`/api/stations/${id}/readings?days=${days}`),
  rainfall: (district: string, days: number) =>
    get<{ day: string; mm: number }[]>(`/api/rainfall?district=${encodeURIComponent(district)}&days=${days}`),
  districts: () => get<District[]>('/api/districts'),
  alerts: (status: 'open' | 'all') => get<Alert[]>(`/api/alerts?status=${status}`),
  ack: (id: number) => get<{ id: number }>(`/api/alerts/${id}/ack`, { method: 'POST' }),
}
