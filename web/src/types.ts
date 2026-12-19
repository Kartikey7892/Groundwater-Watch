export type Risk = 'safe' | 'watch' | 'critical' | 'unknown'

export interface StationSummary {
  id: number
  code: string
  name: string
  state: string
  district: string
  latitude: number
  longitude: number
  source: string
  risk_level: Risk
  latest_mbgl: number | null
  latest_day: string | null
  trend_m_per_year: number | null
  forecast_30d_mbgl: number | null
  faulty_sensor: boolean | null
}

export interface Forecast {
  horizon_days: number
  target_date: string
  predicted_mbgl: number
  lower_mbgl: number
  upper_mbgl: number
}

export interface StationRisk {
  risk_level: Risk
  latest_mbgl: number | null
  latest_day: string | null
  trend_m_per_year: number | null
  forecast_30d_mbgl: number | null
  watch_threshold: number | null
  critical_threshold: number | null
  faulty_sensor: boolean
  anomaly_share_7d: number
  reasons: string[]
}

export interface StationDetail {
  id: number
  code: string
  name: string
  state: string
  district: string
  latitude: number
  longitude: number
  well_depth_m: number | null
  source: string
  risk: StationRisk | null
  forecasts: Forecast[]
  district_summary: string | null
}

export interface Readings {
  daily: { day: string; level_mbgl: number | null; anomalies: number }[]
  anomalies: { observed_at: string; level_mbgl: number; kind: string; score: number | null }[]
}

export interface BacktestRow {
  mae_model_m: number
  mae_persistence_m: number
  mae_seasonal_naive_m: number | null
  improvement_vs_persistence_pct: number | null
  improvement_vs_seasonal_pct: number | null
  interval_half_width_m: Record<string, number>
  interval_80_coverage: number | null
  train_rows: number
  test_rows: number
}

export interface ModelMetrics {
  stations: number
  readings: number
  clean_days: number
  data_start: string
  data_end: string
  synthetic_data: boolean
  flags_by_kind: Record<string, number>
  fault_detection: {
    flagged?: number
    injected_faults?: number
    precision?: number
    recall?: number
    recall_rules_only?: number
    recall_by_kind?: Record<string, number>
  }
  forecast_backtest: Record<string, BacktestRow>
  risk_counts: Record<string, number>
  faulty_sensors: number
  used_rainfall: boolean
  timings: Record<string, number>
}

export interface Overview {
  stations: number
  readings: number
  districts: number
  synthetic: boolean
  latest_reading: string | null
  last_ingest: { id: number; status: string; finished_at: string | null; rows_inserted: number } | null
  last_model_run: { id: number; finished_at: string; metrics: ModelMetrics } | null
  risk_counts: Record<Risk, number>
  open_alerts: number
}

export interface District {
  district: string
  stations: number
  critical: number
  watch: number
  safe: number
  avg_latest_mbgl: number | null
  avg_trend_m_per_year: number | null
  summary: string | null
  summary_source: string | null
}

export interface Alert {
  id: number
  station_id: number
  station_name: string
  district: string
  kind: 'risk_escalated' | 'sensor_fault'
  severity: 'watch' | 'critical' | 'warning'
  message: string
  created_at: string
  acknowledged_at: string | null
}
