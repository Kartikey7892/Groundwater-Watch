import { NavLink, Route, Routes } from 'react-router-dom'
import { api } from './api'
import { AlertsPage } from './pages/AlertsPage'
import { DistrictsPage } from './pages/DistrictsPage'
import { MapPage } from './pages/MapPage'
import { ModelPage } from './pages/ModelPage'
import { StationPage } from './pages/StationPage'
import { useData } from './useData'

const BUBBLES = Array.from({ length: 14 }, (_, i) => i)

function Droplet() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <path d="M12 2.5c3.6 4.3 6.5 8 6.5 11.4A6.5 6.5 0 0 1 5.5 13.9C5.5 10.5 8.4 6.8 12 2.5Z" fill="currentColor" />
      <path d="M9 14.5a3 3 0 0 0 3 3" stroke="#0b2a4a" strokeWidth="1.6" fill="none" strokeLinecap="round" />
    </svg>
  )
}

export default function App() {
  const overview = useData(api.overview, [], 60_000)
  return (
    <div className="app">
      <div className="ocean" aria-hidden="true">
        <div className="rays" />
        {BUBBLES.map((i) => <span key={i} className="bubble" style={{ ['--i' as string]: i }} />)}
      </div>
      <nav className="topbar glass">
        <NavLink to="/" className="brand"><Droplet />Groundwater<span>Watch</span></NavLink>
        <div className="links">
          <NavLink to="/" end>Overview</NavLink>
          <NavLink to="/districts">Districts</NavLink>
          <NavLink to="/alerts">
            Alerts{overview.data?.open_alerts ? <span className="count">{overview.data.open_alerts}</span> : null}
          </NavLink>
          <NavLink to="/model">Model report</NavLink>
        </div>
      </nav>
      {overview.data?.synthetic && (
        <div className="banner">Showing synthetic sample data for demonstration. These are not real measurements.</div>
      )}
      <main>
        <Routes>
          <Route path="/" element={<MapPage />} />
          <Route path="/stations/:id" element={<StationPage />} />
          <Route path="/districts" element={<DistrictsPage />} />
          <Route path="/alerts" element={<AlertsPage />} />
          <Route path="/model" element={<ModelPage />} />
          <Route path="*" element={<div className="page"><p>Page not found.</p></div>} />
        </Routes>
      </main>
      <footer className="footer muted">Groundwater Watch · DWLR monitoring for SIH25068</footer>
    </div>
  )
}
