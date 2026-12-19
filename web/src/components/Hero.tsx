// Big title with the water table running through it: the top half sits above the "surface",
// the lower half is seen through the water.
export function Hero({ onExplore }: { onExplore: () => void }) {
  return (
    <section className="hero">
      <div className="hero-title" aria-label="Groundwater">
        <span className="above" aria-hidden="true">GROUNDWATER</span>
        <span className="below" aria-hidden="true">GROUNDWATER</span>
        <svg className="wave" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 20 Q 75 8 150 20 T 300 20 T 450 20 T 600 20 T 750 20 T 900 20 T 1050 20 T 1200 20 T 1350 20 T 1500 20 V40 H0 Z" />
        </svg>
        <span className="drop" aria-hidden="true" />
      </div>
      <p className="hero-sub">Real-time aquifer monitoring from DWLR sensors</p>
      <p className="hero-note">Fault detection, 30-day forecasts and early warnings for falling water tables</p>
      <button className="glass-btn" onClick={onExplore}>View dashboard</button>
    </section>
  )
}
