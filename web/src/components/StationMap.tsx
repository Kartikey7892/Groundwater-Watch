import 'leaflet/dist/leaflet.css'
import { CircleMarker, MapContainer, TileLayer, Tooltip } from 'react-leaflet'
import { useNavigate } from 'react-router-dom'
import { RISK_COLORS, metres, trendText } from '../format'
import type { StationSummary } from '../types'

export function StationMap({ stations }: { stations: StationSummary[] }) {
  const navigate = useNavigate()
  if (!stations.length) return <div className="map empty">No stations to show.</div>
  const lats = stations.map((s) => s.latitude)
  const lons = stations.map((s) => s.longitude)
  const bounds: [[number, number], [number, number]] = [
    [Math.min(...lats) - 0.1, Math.min(...lons) - 0.1],
    [Math.max(...lats) + 0.1, Math.max(...lons) + 0.1],
  ]
  return (
    <MapContainer bounds={bounds} className="map" scrollWheelZoom={false}>
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {stations.map((s) => (
        <CircleMarker
          key={s.id}
          center={[s.latitude, s.longitude]}
          radius={s.risk_level === 'critical' ? 9 : 7}
          pathOptions={{ color: '#fff', weight: 1.5, fillColor: RISK_COLORS[s.risk_level], fillOpacity: 0.95 }}
          eventHandlers={{ click: () => navigate(`/stations/${s.id}`) }}
        >
          <Tooltip>
            <strong>{s.name}</strong>
            <br />
            {metres(s.latest_mbgl)} below ground · {trendText(s.trend_m_per_year)}
            {s.faulty_sensor ? <><br />Sensor check needed</> : null}
          </Tooltip>
        </CircleMarker>
      ))}
    </MapContainer>
  )
}
