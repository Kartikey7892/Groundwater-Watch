import { api } from '../api'
import { metres, trendText } from '../format'
import { useData } from '../useData'

export function DistrictsPage() {
  const { data, error } = useData(api.districts, [])
  return (
    <div className="page">
      <h1>Districts</h1>
      <p className="muted">Sorted by how fast the water table is falling.</p>
      {error && <p className="error">{error}</p>}
      <div className="district-grid">
        {data?.map((d) => (
          <article key={d.district} className="card">
            <div className="row">
              <h2>{d.district}</h2>
              <span className="muted">{d.stations} wells</span>
            </div>
            <div className="mini-bar" aria-label={`${d.critical} critical, ${d.watch} watch, ${d.safe} safe`}>
              <span className="risk-bg-critical" style={{ flex: d.critical }} />
              <span className="risk-bg-watch" style={{ flex: d.watch }} />
              <span className="risk-bg-safe" style={{ flex: d.safe }} />
            </div>
            <div className="row muted">
              <span>Avg depth {metres(d.avg_latest_mbgl)}</span>
              <span>{trendText(d.avg_trend_m_per_year)}</span>
            </div>
            {d.summary && <p>{d.summary}</p>}
          </article>
        ))}
      </div>
    </div>
  )
}
