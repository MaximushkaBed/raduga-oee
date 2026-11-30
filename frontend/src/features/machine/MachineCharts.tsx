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

/** Часы смены: столбик — минуты остановок и без связи за все смены; окна находок подсвечены. */
export function HourBars({ rows, findings }: { rows: HourStats[]; findings: Finding[] }) {
  const max = Math.max(1, ...rows.map((r) => r.stop_seconds + r.no_signal_seconds))
  const inFinding = (hour: number) => findings.some((f) => hour >= f.from_hour && hour <= f.to_hour)
  return (
    <div className="hour-bars" role="img" aria-label="Минуты остановок и без связи по часам смены">
      {rows.map((r) => (
        <div key={r.hour} className={`hour-col${inFinding(r.hour) ? ' is-finding' : ''}`}>
          <div className="hour-stack" title={hourTitle(r)}>
            <span className="seg seg-NO_SIGNAL" style={{ height: `${(r.no_signal_seconds / max) * 100}%` }} />
            <span className="seg seg-STOP" style={{ height: `${(r.stop_seconds / max) * 100}%` }} />
          </div>
          <span className="hour-value">{minutes(r.stop_seconds + r.no_signal_seconds)}</span>
          <span className="hour-label">{r.hour} ч</span>
        </div>
      ))}
    </div>
  )
}

function hourTitle(r: HourStats): string {
  return `${r.hour}-й час: остановки ${minutes(r.stop_seconds)} (в ${r.stop_shifts} сменах), без связи ${minutes(r.no_signal_seconds)} (в ${r.no_signal_shifts} сменах)`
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
  const W = 800
  const H = 220
  const PAD = { l: 44, r: 10, t: 10, b: 24 }
  const all = [...shifts.flatMap((s) => s.cycle_bins), ...profile].filter((v): v is number => v !== null)
  const ideal = shifts[0]?.ideal_cycle_s ?? 0
  if (all.length === 0) return <p className="muted">Циклов в этих сменах нет.</p>
  const lo = Math.min(ideal, ...all) * 0.95
  const hi = Math.max(...all) * 1.05
  const bins = profile.length || 1
  const x = (i: number) => PAD.l + ((i + 0.5) / bins) * (W - PAD.l - PAD.r)
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b)
  const path = (values: (number | null)[]) =>
    values
      .map((v, i) => (v === null ? null : `${i === 0 || values[i - 1] === null ? 'M' : 'L'} ${x(i)} ${y(v)}`))
      .filter(Boolean)
      .join(' ')
  return (
    <svg className="cycle-overlay" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Средний цикл по сменам">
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
      {ideal > 0 && <line className="co-ideal" x1={PAD.l} x2={W - PAD.r} y1={y(ideal)} y2={y(ideal)} />}
      {shifts.map((s) => (
        <path key={s.shift_id} className="co-shift" d={path(s.cycle_bins)}>
          <title>{s.shift}</title>
        </path>
      ))}
      <path className="co-median" d={path(profile)} />
    </svg>
  )
}
