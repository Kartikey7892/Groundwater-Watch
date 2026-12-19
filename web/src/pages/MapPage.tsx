import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { CountUp } from '../components/CountUp'
import { Hero } from '../components/Hero'
import { RiskBadge } from '../components/RiskBadge'
import { StationMap } from '../components/StationMap'
import { RISK_LABELS, metres, trendText, when } from '../format'
import type { Risk } from '../types'
import { useData } from '../useData'

const RISKS: Risk[] = ['critical', 'watch', 'safe', 'unknown']
const REFRESH_MS = 60_000

export function MapPage() {
  const overview = useData(api.overview, [], REFRESH_MS)
  const stations = useData(api.stations, [], REFRESH_MS)
  const [risk, setRisk] = useState<Risk | ''>('')
  const [district, setDistrict] = useState('')
  const dashboard = useRef<HTMLDivElement>(null)

  const all = useMemo(() => stations.data ?? [], [stations.data])
  const districts = useMemo(() => [...new Set(all.map((s) => s.district))].sort(), [all])
  const shown = all.filter((s) => (!risk || s.risk_level === risk) && (!district || s.district === district))
  const hotspots = useMemo(
    () => [...all].filter((s) => s.trend_m_per_year !== null).sort((a, b) => (b.trend_m_per_year ?? 0) - (a.trend_m_per_year ?? 0)).slice(0, 5),
    [all],
  )
  const avgDepth = useMemo(() => {
    const v = all.map((s) => s.latest_mbgl).filter((x): x is number => x !== null)
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
  }, [all])
  const o = overview.data

  return (
    <div className="page">
      <Hero onExplore={() => dashboard.current?.scrollIntoView({ behavior: 'smooth' })} />

      {(overview.error || stations.error) && <p className="error">{overview.error || stations.error}</p>}

      <div ref={dashboard} className="glass panel analytics">
        <div className="panel-head">
          <div>
            <h2>Today's analytics</h2>
            <p className="muted">Tracking every well to catch a falling water table early.</p>
          </div>
          <span className="live"><i />Live{overview.updatedAt ? ` · updated ${new Date(overview.updatedAt).toLocaleTimeString('en-IN', { timeStyle: 'short' })}` : ''}</span>
        </div>

        {o && (
          <section className="tiles">
            <div className="tile">
              <strong><CountUp value={o.stations} /><em>wells</em></strong>
              <span>{o.districts} districts monitored</span>
            </div>
            <div className="tile">
              <strong><CountUp value={o.readings} /><em>readings</em></strong>
              <span>Latest {when(o.latest_reading)}</span>
            </div>
            <div className="tile">
              <strong>{avgDepth === null ? '–' : <CountUp value={avgDepth} decimals={1} />}<em>m deep</em></strong>
              <span>Average depth to water</span>
            </div>
            <Link className="tile tile-link" to="/alerts">
              <strong><CountUp value={o.open_alerts} /><em>alerts</em></strong>
              <span>Open now · view all →</span>
            </Link>
          </section>
        )}

        {o && (
          <section className="risk-row" aria-label="Filter wells by risk">
            {RISKS.slice(0, 3).map((r) => (
              <button
                key={r}
                className={`risk-chip chip-${r} ${risk === r ? 'active' : ''}`}
                aria-pressed={risk === r}
                onClick={() => setRisk(risk === r ? '' : r)}
              >
                <i className={`dot risk-bg-${r}`} />
                <b><CountUp value={o.risk_counts[r] ?? 0} /></b> {RISK_LABELS[r]}
              </button>
            ))}
            {risk && <button className="clear" onClick={() => setRisk('')}>Clear filter</button>}
          </section>
        )}

        <section className="map-layout">
          <div className="sub-panel map-card">
            <div className="row">
              <div>
                <h3>Risk map</h3>
                <p className="muted">Where the water table is falling fastest</p>
              </div>
              <div className="legend">
                {RISKS.map((r) => <span key={r}><i className={`dot risk-bg-${r}`} />{RISK_LABELS[r]}</span>)}
              </div>
            </div>
            <StationMap stations={shown} />
          </div>

          <aside className="sub-panel hotspots">
            <h3>Hotspots</h3>
            <p className="muted">Fastest long-term decline</p>
            <ol>
              {hotspots.map((s, i) => (
                <li key={s.id}>
                  <Link to={`/stations/${s.id}`}>
                    <span className="rank">H-{i + 1}</span>
                    <span className="hs-body">
                      <strong>{s.name}</strong>
                      <small>{trendText(s.trend_m_per_year)} · {metres(s.latest_mbgl)} now</small>
                    </span>
                  </Link>
                </li>
              ))}
              {!hotspots.length && <li className="muted">Trends appear after the Python worker runs.</li>}
            </ol>
          </aside>
        </section>
      </div>

      <section className="glass panel list">
        <div className="row">
          <div>
            <h2>All wells</h2>
            <p className="muted">{shown.length} wells, most at risk first</p>
          </div>
          <div className="filters">
            <select aria-label="District" value={district} onChange={(e) => setDistrict(e.target.value)}>
              <option value="">All districts</option>
              {districts.map((d) => <option key={d}>{d}</option>)}
            </select>
            <select aria-label="Risk" value={risk} onChange={(e) => setRisk(e.target.value as Risk | '')}>
              <option value="">All risk levels</option>
              {RISKS.map((r) => <option key={r} value={r}>{RISK_LABELS[r]}</option>)}
            </select>
          </div>
        </div>
        <ul className="well-grid">
          {shown.map((s) => (
            <li key={s.id}>
              <Link to={`/stations/${s.id}`} className={`well well-${s.risk_level}`}>
                <div className="row">
                  <strong>{s.name}</strong>
                  <RiskBadge risk={s.risk_level} />
                </div>
                <div className="depth">
                  <span className="gauge" aria-hidden="true">
                    <span style={{ height: `${Math.min(100, ((s.latest_mbgl ?? 0) / 30) * 100)}%` }} />
                  </span>
                  <span>
                    <b>{metres(s.latest_mbgl)}</b> below ground
                    <br />
                    <small>{trendText(s.trend_m_per_year)} · {s.district}</small>
                  </span>
                </div>
                {s.faulty_sensor && <div className="warn">Sensor check needed</div>}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
