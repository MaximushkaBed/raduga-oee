/**
 * Графики экрана «Станок». Ось X у всех трёх — время от начала смены, поэтому смены разных дней
 * накладываются и повторения видны глазом:
 * - ShiftRaster — смены строками, отрезки состояний (как мини-график хода смены, но все смены разом);
 * - HourBars — минуты остановок и без связи на каждом часу смены по всем сменам, окно находки подсвечено;
 * - CycleOverlay — средний цикл каждой смены тонкой линией и медиана по сменам, плюс норматив.
 */
import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { STATE_TITLES, date, minutes } from '../../shared/format'
import { useChartWidth } from '../charts/useChartWidth'
import { shiftTone } from '../shifts/tone'
import { TonePill } from '../shifts/cells'
import { hourLabels, shiftShare, type Finding, type HistoryShift, type HourStats } from './history'

/** Растр: строка на смену, отрезки по времени от её начала; строка ведёт в разбор смены. */
export function ShiftRaster({
  shifts,
  hours,
  shiftUrl,
}: {
  shifts: HistoryShift[]
  hours: number
  shiftUrl: (id: string) => string
}) {
  return (
    <div className="raster">
      <div className="raster-axis" aria-hidden="true">
        <span />
        <div className="raster-hours">
          {hourLabels(hours).map((h) => (
            <span key={h}>{h}</span>
          ))}
        </div>
      </div>
      <ul className="raster-rows" aria-label="Смены станка по времени от начала смены">
        {shifts.map((s) => (
          <li key={s.shift_id}>
            <Link to={shiftUrl(s.shift_id)} className="raster-label">
              <b>{s.shift}</b> <span className="muted small">{date(s.date)}</span>
              <TonePill tone={shiftTone(s)} />
            </Link>
            <div className="raster-bar" style={{ '--hours': hours } as CSSProperties}>
              {s.timeline.map((p) => (
                <span
                  key={p.from_s}
                  className={`seg seg-${p.state}`}
                  style={{
                    left: `${shiftShare(p.from_s, hours) * 100}%`,
                    width: `${(shiftShare(p.to_s, hours) - shiftShare(p.from_s, hours)) * 100}%`,
                  }}
                  title={`${s.shift}: ${STATE_TITLES[p.state] ?? p.state}, ${minutes(p.to_s - p.from_s)} с ${clock(p.from_s)}`}
                />
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** «с 4 ч 20 мин» от начала смены. */
function clock(seconds: number): string {
  const m = Math.round(seconds / 60)
  return `${Math.floor(m / 60)} ч ${m % 60} мин от начала`
}

/** Минуты STOP и NO_SIGNAL имеют общую шкалу, каждый вид наблюдений занимает свою колонку. */
export function HourBars({ rows, findings }: { rows: HourStats[]; findings: Finding[] }) {
  const max = Math.max(1, ...rows.flatMap((r) => [r.stop_seconds, r.no_signal_seconds]))
  return (
    <table className="hour-bars" aria-label="Минуты остановок и без связи по часам смены">
      <thead>
        <tr>
          <th scope="col">Час смены</th>
          <th scope="col">Остановки</th>
          <th scope="col">Без связи</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.hour}>
            <th scope="row">{r.hour} ч</th>
            {(['STOP', 'NO_SIGNAL'] as const).map((state) => {
              const seconds = state === 'STOP' ? r.stop_seconds : r.no_signal_seconds
              const repeated = findings.some((f) => f.state === state && r.hour >= f.from_hour && r.hour <= f.to_hour)
              return (
                <td key={state} className={repeated ? 'hour-repeat' : undefined}>
                  {minutes(seconds)}
                  {repeated && <span className="sr-only"> · повторяется</span>}
                  <span className="hour-track" aria-hidden="true">
                    <i className={`seg seg-${state}`} style={{ width: `${(100 * seconds) / max}%` }} />
                  </span>
                </td>
              )
            })}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/**
 * Наложение циклов: тонкие линии — средний цикл каждой смены по 15-минутным ячейкам, толстая — медиана
 * по сменам, пунктир — норматив. Пропуски (нет циклов — простой, перерыв) рвут линию, а не тянут её к нулю.
 */
export function CycleOverlay({
  shifts,
  profile,
  hours,
}: {
  shifts: HistoryShift[]
  profile: (number | null)[]
  hours: number
}) {
  const [chartRef, W] = useChartWidth(800)
  const H = 220
  const PAD = { l: 44, r: 10, t: 10, b: 24 }
  const all = [...shifts.flatMap((s) => s.cycle_bins), ...profile].filter((v): v is number => v !== null)
  const ideal = shifts[0]?.ideal_cycle_s
  const commonIdeal = ideal > 0 && shifts.every((s) => s.ideal_cycle_s === ideal) ? ideal : null
  if (all.length === 0) return <p className="muted">Циклов в этих сменах нет.</p>
  if (commonIdeal !== null) all.push(commonIdeal)
  const lo = Math.min(...all) * 0.95
  const hi = Math.max(...all, lo + 0.1) * 1.05
  const bins = profile.length || 1
  const x = (i: number) => PAD.l + ((i + 0.5) / bins) * (W - PAD.l - PAD.r)
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b)
  const path = (values: (number | null)[]) =>
    values
      .map((v, i) => (v === null ? null : `${i === 0 || values[i - 1] === null ? 'M' : 'L'} ${x(i)} ${y(v)}`))
      .filter(Boolean)
      .join(' ')
  return (
    <svg
      ref={chartRef}
      className="cycle-overlay"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Средний цикл по сменам"
    >
      {[lo, (lo + hi) / 2, hi].map((v) => (
        <g key={v}>
          <line className="co-grid" x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} />
          <text className="co-tick" x={PAD.l - 6} y={y(v) + 4} textAnchor="end">
            {Math.round(v)} с
          </text>
        </g>
      ))}
      {hourLabels(hours).map((h, i) => (
        <text
          key={h}
          className="co-tick"
          x={PAD.l + ((i + 0.5) / hours) * (W - PAD.l - PAD.r)}
          y={H - 6}
          textAnchor="middle"
        >
          {h}
        </text>
      ))}
      {commonIdeal !== null && (
        <line className="co-ideal" x1={PAD.l} x2={W - PAD.r} y1={y(commonIdeal)} y2={y(commonIdeal)} />
      )}
      {shifts.map((s) => (
        <path key={s.shift_id} className="co-shift" d={path(s.cycle_bins)}>
          <title>{s.shift}</title>
        </path>
      ))}
      <path className="co-median" d={path(profile)} />
    </svg>
  )
}
