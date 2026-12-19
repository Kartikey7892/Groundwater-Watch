import type { Risk } from './types'

export const RISK_COLORS: Record<Risk, string> = {
  critical: '#ff7a59',
  watch: '#ffc857',
  safe: '#4ade9f',
  unknown: '#9aa9bb',
}

export const RISK_LABELS: Record<Risk, string> = {
  critical: 'Critical',
  watch: 'Watch',
  safe: 'Safe',
  unknown: 'Unknown',
}

export const metres = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '–' : `${v.toFixed(digits)} m`)

export function trendText(v: number | null | undefined): string {
  if (v === null || v === undefined) return '–'
  if (Math.abs(v) < 0.05) return 'stable'
  return v > 0 ? `${v.toFixed(2)} m/yr deeper` : `${Math.abs(v).toFixed(2)} m/yr shallower`
}

export function when(iso: string | null | undefined): string {
  if (!iso) return '–'
  return new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })
}

export const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 1000) / 10}%`)
