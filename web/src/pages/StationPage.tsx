import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import { LevelChart } from '../components/LevelChart'
import { RiskBadge } from '../components/RiskBadge'
import { metres, pct, trendText } from '../format'
import { useData } from '../useData'

const RANGES = [90, 365, 1095]

export function StationPage() {
  const id = Number(useParams().id)
  const [days, setDays] = useState(365)
  const station = useData(() => api.station(id), [id])
  const readings = useData(() => api.readings(id, days), [id, days])
  const district = station.data?.district
  const rain = useData(() => (district ? api.rainfall(district, days) : Promise.resolve([])), [district, days])

  if (station.error) return <div className="page"><p className="error">{station.error}</p><Link to="/">Back to map</Link></div>
  const s = station.data
  if (!s) return <div className="page"><p className="muted">Loading…</p></div>
  const r = s.risk
  const f30 = s.forecasts.find((f) => f.horizon_days === 30)

  return (
    <div className="page">
      <Link to="/" className="back">← All wells</Link>
      <header className="station-head">
        <div>
          <h1>{s.name}</h1>
          <p className="muted">{s.code} · {s.district}, {s.state} · {s.latitude.toFixed(3)}, {s.longitude.toFixed(3)}{s.well_depth_m ? ` · well ${s.well_depth_m} m deep` : ''}</p>
        </div>
        <RiskBadge risk={r?.risk_level ?? 'unknown'} />
      </header>

      <section className="cards">
        <div className="card stat"><span>Depth to water now</span><strong>{metres(r?.latest_mbgl, 2)}</strong><small>{r?.latest_day ?? ''}</small></div>
        <div className="card stat"><span>Long-term trend</span><strong className="small">{trendText(r?.trend_m_per_year)}</strong><small>adjusted for season and rainfall</small></div>
        <div className="card stat"><span>Forecast in 30 days</span><strong>{metres(f30?.predicted_mbgl, 2)}</strong><small>{f30 ? `80% range ${f30.lower_mbgl.toFixed(1)}–${f30.upper_mbgl.toFixed(1)} m` : 'not enough data'}</small></div>
        <div className="card stat"><span>Sensor health</span><strong className="small">{r?.faulty_sensor ? 'Check needed' : 'OK'}</strong><small>{pct(r?.anomaly_share_7d)} of last 7 days flagged</small></div>
      </section>

      {r && (
        <section className="card">
          <h2>Why this risk level</h2>
          <ul className="reasons">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
        </section>
      )}

      <section className="card">
        <div className="row">
          <h2>Water level and forecast</h2>
          <div className="tabs">
            {RANGES.map((d) => (
              <button key={d} className={d === days ? 'active' : ''} onClick={() => setDays(d)}>
                {d === 90 ? '3 months' : d === 365 ? '1 year' : '3 years'}
              </button>
            ))}
          </div>
        </div>
        {readings.error && <p className="error">{readings.error}</p>}
        {readings.data ? (
          <LevelChart
            readings={readings.data}
            forecasts={s.forecasts}
            watch={r?.watch_threshold}
            critical={r?.critical_threshold}
            rain={rain.data ?? []}
          />
        ) : (
          <p className="muted">Loading readings…</p>
        )}
        <p className="muted small-print">
          Red dots are readings the fault detector flagged and left out of the daily line (readings far off the scale,
          such as a sensor reading 0 m, are drawn at the edge of the chart). The shaded band is where the
          real level should fall 80% of the time, based on past forecast errors.
        </p>
      </section>

      {s.district_summary && (
        <section className="card">
          <h2>{s.district} district</h2>
          <p>{s.district_summary}</p>
        </section>
      )}
    </div>
  )
}
