import { RISK_COLORS, RISK_LABELS } from '../format'
import type { Risk } from '../types'

export function RiskBadge({ risk }: { risk: Risk }) {
  return (
    <span className="badge" style={{ background: RISK_COLORS[risk] }}>
      {RISK_LABELS[risk]}
    </span>
  )
}
