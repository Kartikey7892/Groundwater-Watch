import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlertsPage } from './pages/AlertsPage'
import { DistrictsPage } from './pages/DistrictsPage'
import { ModelPage } from './pages/ModelPage'
import { RiskBadge } from './components/RiskBadge'
import { metres, pct, trendText } from './format'

function mockFetch(routes: Record<string, unknown>) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`
    const match = Object.keys(routes).find((k) => key.startsWith(k))
    if (!match) return new Response(JSON.stringify({ error: 'not mocked' }), { status: 404 })
    return new Response(JSON.stringify(routes[match]), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('format helpers', () => {
  it('formats depth, trend and percentages', () => {
    expect(metres(15.237)).toBe('15.2 m')
    expect(metres(null)).toBe('–')
    expect(trendText(1.234)).toBe('1.23 m/yr deeper')
    expect(trendText(-0.5)).toBe('0.50 m/yr shallower')
    expect(trendText(0.01)).toBe('stable')
    expect(pct(0.8045)).toBe('80.5%')
  })
})

describe('RiskBadge', () => {
  it('shows the risk label', () => {
    render(<RiskBadge risk="critical" />)
    expect(screen.getByText('Critical')).toBeInTheDocument()
  })
})

describe('AlertsPage', () => {
  it('lists open alerts and acknowledges one', async () => {
    const alert = { id: 7, station_id: 3, station_name: 'Ghaziabad Well 2', district: 'Ghaziabad', kind: 'risk_escalated',
      severity: 'critical', message: 'Ghaziabad Well 2 moved from safe to critical.', created_at: '2026-12-19T08:00:00Z', acknowledged_at: null }
    const fetchMock = mockFetch({ 'GET /api/alerts': [alert], 'POST /api/alerts/7/ack': { id: 7 } })
    render(<MemoryRouter><AlertsPage /></MemoryRouter>)
    expect(await screen.findByText('Ghaziabad Well 2 moved from safe to critical.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/alerts/7/ack', { method: 'POST' }))
  })
})

describe('DistrictsPage', () => {
  it('shows each district with its summary', async () => {
    mockFetch({ 'GET /api/districts': [{ district: 'Meerut', stations: 5, critical: 1, watch: 2, safe: 2, avg_latest_mbgl: 14.2,
      avg_trend_m_per_year: 0.71, summary: 'Meerut: 5 wells monitored.', summary_source: 'template' }] })
    render(<MemoryRouter><DistrictsPage /></MemoryRouter>)
    expect(await screen.findByText('Meerut')).toBeInTheDocument()
    expect(screen.getByText('0.71 m/yr deeper')).toBeInTheDocument()
    expect(screen.getByText('Meerut: 5 wells monitored.')).toBeInTheDocument()
  })
})

describe('ModelPage', () => {
  it('shows backtest results against baselines and flags synthetic data', async () => {
    mockFetch({
      'GET /api/overview': {
        last_model_run: {
          id: 2, finished_at: '2026-12-19T08:00:00Z',
          metrics: {
            stations: 40, readings: 1000, clean_days: 900, data_start: '2024-01-01', data_end: '2026-12-19', synthetic_data: true,
            flags_by_kind: { spike: 3 }, used_rainfall: true, risk_counts: {}, faulty_sensors: 0, timings: { backtest_s: 4.1 },
            fault_detection: { precision: 0.99, recall: 0.95, recall_rules_only: 0.93, recall_by_kind: { spike: 0.9 } },
            forecast_backtest: { '30d': { mae_model_m: 0.372, mae_persistence_m: 0.755, mae_seasonal_naive_m: 0.458,
              improvement_vs_persistence_pct: 50.8, improvement_vs_seasonal_pct: 18.8, interval_half_width_m: { dry: 0.1 },
              interval_80_coverage: 0.782, train_rows: 10, test_rows: 5 } },
          },
        },
      },
    })
    render(<MemoryRouter><ModelPage /></MemoryRouter>)
    expect(await screen.findByText('0.372')).toBeInTheDocument()
    expect(screen.getByText('50.8%')).toBeInTheDocument()
    expect(screen.getByText('78.2%')).toBeInTheDocument()
    expect(screen.getByText(/synthetic sample data/)).toBeInTheDocument()
  })
})
