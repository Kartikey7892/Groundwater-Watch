import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { when } from '../format'
import { useData } from '../useData'

const KIND_LABEL = { risk_escalated: 'Risk increased', sensor_fault: 'Sensor fault' }

export function AlertsPage() {
  const [status, setStatus] = useState<'open' | 'all'>('open')
  const { data, error, reload } = useData(() => api.alerts(status), [status])
  const [actionError, setActionError] = useState('')

  async function acknowledge(id: number) {
    try {
      setActionError('')
      await api.ack(id)
      reload()
    } catch (e) {
      setActionError((e as Error).message)
    }
  }

  return (
    <div className="page">
      <div className="row">
        <h1>Alerts</h1>
        <div className="tabs">
          <button className={status === 'open' ? 'active' : ''} onClick={() => setStatus('open')}>Open</button>
          <button className={status === 'all' ? 'active' : ''} onClick={() => setStatus('all')}>All</button>
        </div>
      </div>
      {(error || actionError) && <p className="error">{error || actionError}</p>}
      {data?.length === 0 && <p className="muted">No {status === 'open' ? 'open ' : ''}alerts.</p>}
      <ul className="alerts">
        {data?.map((a) => (
          <li key={a.id} className={`card alert sev-${a.severity}`}>
            <div className="row">
              <strong>{KIND_LABEL[a.kind]} · <Link to={`/stations/${a.station_id}`}>{a.station_name}</Link></strong>
              <span className="muted">{when(a.created_at)}</span>
            </div>
            <p>{a.message}</p>
            {a.acknowledged_at ? (
              <span className="muted">Acknowledged {when(a.acknowledged_at)}</span>
            ) : (
              <button className="secondary" onClick={() => acknowledge(a.id)}>Acknowledge</button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
