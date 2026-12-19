import {
  BarElement, Chart as ChartJS, Filler, Legend, LinearScale, LineElement, PointElement, Tooltip,
  type ChartData, type ChartOptions,
} from 'chart.js'
import { Bar, Line } from 'react-chartjs-2'
import type { Forecast, Readings } from '../types'

ChartJS.register(LinearScale, PointElement, LineElement, BarElement, Filler, Tooltip, Legend)
// Colours for the dark water theme.
ChartJS.defaults.color = 'rgba(226, 239, 255, 0.75)'
ChartJS.defaults.borderColor = 'rgba(255, 255, 255, 0.1)'
ChartJS.defaults.font.family = "'Montserrat Variable', system-ui, sans-serif"

const DAY = 86400000
const toTime = (d: string) => Date.parse(d.length === 10 ? `${d}T00:00:00Z` : d)
// Same y-axis width on both charts so their time axes line up exactly.
const fixedWidth = (axis: { width: number }) => {
  axis.width = 64
}
const dateTick = (value: number | string) =>
  new Date(Number(value)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })

interface Props {
  readings: Readings
  forecasts: Forecast[]
  watch?: number | null
  critical?: number | null
  rain?: { day: string; mm: number }[]
}

type Point = { x: number; y: number; raw?: number }

export function LevelChart({ readings, forecasts, watch, critical, rain }: Props) {
  const history = readings.daily.filter((d) => d.level_mbgl !== null).map((d) => ({ x: toTime(d.day), y: d.level_mbgl as number }))
  const last = history.at(-1)
  const forecastLine = last ? [last, ...forecasts.map((f) => ({ x: toTime(f.target_date), y: f.predicted_mbgl }))] : []
  const upper = last ? [last, ...forecasts.map((f) => ({ x: toTime(f.target_date), y: f.upper_mbgl }))] : []
  const lower = last ? [last, ...forecasts.map((f) => ({ x: toTime(f.target_date), y: f.lower_mbgl }))] : []
  const xMin = history[0]?.x
  const xMax = (forecastLine.at(-1)?.x ?? last?.x ?? 0) + 3 * DAY
  // Scale the y axis to the real water level, not to faulty readings (a drop-out reads 0 m).
  const visible = [...history, ...upper, ...lower].map((p) => p.y).concat([watch, critical].filter((v): v is number => v != null))
  const yMin = visible.length ? Math.floor(Math.min(...visible) - 1) : undefined
  const yMax = visible.length ? Math.ceil(Math.max(...visible) + 1) : undefined
  const flagged: Point[] = readings.anomalies.map((a) => {
    const y = yMin !== undefined && yMax !== undefined ? Math.min(Math.max(a.level_mbgl, yMin), yMax) : a.level_mbgl
    return { x: toTime(a.observed_at), y, raw: a.level_mbgl }
  })
  const threshold = (label: string, y: number | null | undefined, color: string) =>
    y == null || xMin === undefined
      ? []
      : [{ label, data: [{ x: xMin, y }, { x: xMax, y }], borderColor: color, borderDash: [4, 4], borderWidth: 1, pointRadius: 0 }]

  const data: ChartData<'line', Point[]> = {
    datasets: [
      { label: 'Depth to water (daily)', data: history, borderColor: '#7cd3ff', borderWidth: 2, pointRadius: 0, tension: 0.2, fill: 'start', backgroundColor: 'rgba(70, 180, 240, 0.14)' },
      {
        label: 'Flagged readings',
        data: flagged,
        showLine: false, pointRadius: 3, pointBackgroundColor: '#ff5d73', borderColor: '#ff5d73',
      },
      { label: '80% range', data: upper, borderColor: 'transparent', pointRadius: 0, fill: '+1', backgroundColor: 'rgba(255,200,87,0.22)' },
      { label: 'range-low', data: lower, borderColor: 'transparent', pointRadius: 0 },
      { label: 'Forecast', data: forecastLine, borderColor: '#ffc857', borderDash: [6, 4], borderWidth: 2, pointRadius: 3 },
      ...threshold('Watch level (90th pct)', watch, '#ffc857'),
      ...threshold('Deepest on record', critical, '#ff7a59'),
    ],
  }
  const options: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'nearest', intersect: false },
    scales: {
      x: { type: 'linear', min: xMin, max: xMax, ticks: { callback: dateTick, maxTicksLimit: 8 } },
      y: { reverse: true, min: yMin, max: yMax, afterFit: fixedWidth, title: { display: true, text: 'Metres below ground (deeper is lower)' } },
    },
    plugins: {
      legend: { labels: { filter: (item) => item.text !== 'range-low', boxWidth: 12 } },
      tooltip: {
        callbacks: {
          title: (items) => dateTick(items[0].parsed.x ?? 0),
          label: (item) => {
            const raw = (item.raw as Point).raw
            return `${item.dataset.label}: ${Number(raw ?? item.parsed.y).toFixed(2)} m`
          },
        },
      },
    },
  }
  return (
    <>
      <div className="chart" role="img" aria-label="Water level history and forecast">
        <Line data={data} options={options} />
      </div>
      {rain && rain.length > 0 && <RainChart rain={rain} min={xMin} max={xMax} />}
    </>
  )
}

function RainChart({ rain, min, max }: { rain: { day: string; mm: number }[]; min?: number; max?: number }) {
  const data: ChartData<'bar', { x: number; y: number }[]> = {
    datasets: [{ label: 'District rainfall (mm/day)', data: rain.map((r) => ({ x: toTime(r.day), y: r.mm })), backgroundColor: '#46b4f0', barThickness: 2 }],
  }
  const options: ChartOptions<'bar'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    scales: {
      x: { type: 'linear', min, max, offset: false, ticks: { callback: dateTick, maxTicksLimit: 8 } },
      y: { afterFit: fixedWidth, title: { display: true, text: 'Rain (mm/day)' } },
    },
    plugins: { legend: { display: false }, tooltip: { callbacks: { title: (items) => dateTick(items[0].parsed.x ?? 0) } } },
  }
  return (
    <div className="chart small" role="img" aria-label="Daily rainfall">
      <Bar data={data} options={options} />
    </div>
  )
}
