import { api } from '../api'
import { pct, when } from '../format'
import { useData } from '../useData'

export function ModelPage() {
  const { data, error } = useData(api.overview, [])
  const run = data?.last_model_run
  const m = run?.metrics
  return (
    <div className="page">
      <h1>Model report</h1>
      {error && <p className="error">{error}</p>}
      {!run && data && <p className="muted">No model run yet. Start the Python worker.</p>}
      {m && (
        <>
          <p className="muted">
            Run #{run.id}, finished {when(run.finished_at)}. {m.stations} wells, {m.readings.toLocaleString('en-IN')} readings
            from {m.data_start} to {m.data_end}. Rainfall {m.used_rainfall ? 'used' : 'not available'}.
          </p>
          {m.synthetic_data && (
            <p className="note">These numbers come from synthetic sample data. Import real readings to measure real-world accuracy.</p>
          )}

          <section className="card">
            <h2>Forecast accuracy (backtest on the last 180 days)</h2>
            <p className="muted">Mean absolute error in metres: lower is better. Each model is compared with two simple baselines.</p>
            <table>
              <thead>
                <tr><th>Horizon</th><th>Model</th><th>Persistence</th><th>Same change as last year</th><th>Better than persistence</th><th>Better than last year</th><th>80% range coverage</th></tr>
              </thead>
              <tbody>
                {Object.entries(m.forecast_backtest).map(([h, b]) => (
                  <tr key={h}>
                    <td>{h.replace('d', ' days')}</td>
                    <td><strong>{b.mae_model_m.toFixed(3)}</strong></td>
                    <td>{b.mae_persistence_m.toFixed(3)}</td>
                    <td>{b.mae_seasonal_naive_m?.toFixed(3) ?? '–'}</td>
                    <td>{b.improvement_vs_persistence_pct ?? '–'}%</td>
                    <td>{b.improvement_vs_seasonal_pct ?? '–'}%</td>
                    <td>{pct(b.interval_80_coverage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card">
            <h2>Sensor fault detection</h2>
            <p>Flagged readings: {Object.entries(m.flags_by_kind).map(([k, v]) => `${v} ${k.replaceAll('_', ' ')}`).join(', ')}.</p>
            {m.fault_detection.precision !== undefined && (
              <table>
                <tbody>
                  <tr><td>Precision (flags that were real faults)</td><td>{pct(m.fault_detection.precision)}</td></tr>
                  <tr><td>Recall (faults that were caught)</td><td>{pct(m.fault_detection.recall)}</td></tr>
                  <tr><td>Recall with rules only (no Isolation Forest)</td><td>{pct(m.fault_detection.recall_rules_only)}</td></tr>
                  {Object.entries(m.fault_detection.recall_by_kind ?? {}).map(([k, v]) => (
                    <tr key={k}><td>Recall for {k} faults</td><td>{pct(v)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="card">
            <h2>Run time</h2>
            <p>{Object.entries(m.timings).map(([k, v]) => `${k.replace(/_s$/, '').replaceAll('_', ' ')} ${v}s`).join(' · ')}</p>
          </section>
        </>
      )}
    </div>
  )
}
