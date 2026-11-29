import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Analysis, Episode, StateRow } from '../shared/types'
import { int, ms, range, STATE_TITLES, time, timeSec } from '../shared/format'

function usePlotWidth() {
  const ref = useRef<SVGSVGElement>(null)
  const [width, setWidth] = useState(820)
  useEffect(() => {
    if (!ref.current) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width))
    })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])
  return {ref, width}
}

function hourTicks(start: number, end: number) {
  const out: number[] = []
  // от начала смены с шагом 2 ч: 08:00, 10:00 … 16:00 по местному времени
  const step = 2 * 3600_000
  const hour = 3600_000
  for (let t = Math.ceil(start / hour) * hour; t <= end; t += step) out.push(t)
  return out
}

/** Для короткого окна — пять равных делений с секундами (08:43:30, 08:53:30 …). */
function windowTicks(start: number, end: number) {
  return [0, 1, 2, 3, 4].map((i) => start + ((end - start) * i) / 4)
}

export interface CycleRow {
  no: number
  end: string
  duration_s: number
  produced: number
}

export interface CyclesChartProps {
  start: string
  end: string
  cycles: CycleRow[]
  ideal: number
  episodes: Pick<Episode, 'index' | 'start' | 'end' | 'avg_duration_s'>[]
  selected?: number | null
  onSelect?: (index: number) => void
  label: string
}

export const shiftChartProps = (a: Analysis): CyclesChartProps => ({
  start: a.context.start,
  end: a.context.end,
  cycles: a.cycles,
  ideal: a.metrics.ideal_cycle_s,
  episodes: a.episodes,
  label: `Длительность циклов смены ${a.context.shift}`,
})

/** Длительность циклов по времени их завершения. Линия рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL). */
export function CyclesChart({ start, end, cycles, ideal, episodes, selected = null, onSelect, label }: CyclesChartProps) {
  const {ref, width: W} = usePlotWidth()
  const H = W < 420 ? 180 : 210
  const pad = { l: 44, r: 12, t: 12, b: 26 }
  const x0 = ms(start)
  const x1 = ms(end)
  const short = x1 - x0 <= 3 * 3600_000
  const maxDur = Math.max(ideal, ...cycles.map((c) => c.duration_s))
  const yMin = ideal * 0.75
  const yMax = maxDur * 1.15
  const sx = (t: number) => pad.l + ((Math.min(Math.max(t, x0), x1) - x0) / (x1 - x0)) * (W - pad.l - pad.r)
  const sy = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b)

  const path = useMemo(() => {
    let d = ''
    let prevEnd: number | null = null
    for (const c of cycles) {
      const e = ms(c.end)
      const s0 = e - c.duration_s * 1000
      if (e < x0 || s0 > x1) continue
      const gap = prevEnd === null || Math.abs(s0 - prevEnd) > 1000
      // ступенька: цикл занимает отрезок [начало, завершение] на своей длительности
      d += `${gap ? 'M' : 'L'}${sx(s0).toFixed(1)},${sy(c.duration_s).toFixed(1)}L${sx(e).toFixed(1)},${sy(c.duration_s).toFixed(1)}`
      prevEnd = e
    }
    return d
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cycles, start, end, ideal, W])

  const yTicks = Array.from(new Set([ideal, ...episodes.map((e) => Math.round(e.avg_duration_s))])).sort((p, q) => p - q)
  const xTicks = (short ? windowTicks(x0, x1) : hourTicks(x0, x1)).filter((_, i, arr) => W >= 420 || i % 2 === 0 || i === arr.length - 1)

  return (
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="chart" role={onSelect ? "group" : "img"} aria-label={`${label}, идеальный цикл ${ideal} с`}>
      {episodes.map((e) => (
        <rect
          key={e.index}
          className={`episode-band${selected === e.index ? ' selected' : ''}${onSelect ? '' : ' static'}`}
          x={sx(ms(e.start))}
          y={pad.t}
          width={Math.max(2, sx(ms(e.end)) - sx(ms(e.start)))}
          height={H - pad.t - pad.b}
          onClick={onSelect ? () => onSelect(e.index) : undefined}
          tabIndex={onSelect ? 0 : undefined}
          role={onSelect ? 'button' : undefined}
          aria-label={onSelect ? `Замедление ${e.index}: ${range(e.start, e.end)}` : undefined}
          onKeyDown={onSelect ? (ev) => (ev.key === 'Enter' || ev.key === ' ') && onSelect(e.index) : undefined}
        />
      ))}
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="axis" />
      {yTicks.map((v) => (
        <text key={v} x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
          {v} с
        </text>
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={sy(ideal)} y2={sy(ideal)} className="ideal-line" />
      <text x={W - pad.r - 4} y={sy(ideal) + 16} textAnchor="end" className="tick">
        Идеальный цикл · {ideal} с
      </text>
      <path d={path} className="cycle-line" />
      {xTicks.map((t, i) => (
        <text key={t} x={sx(t)} y={H - 6} textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'} className="tick">
          {short ? timeSec(new Date(t).toISOString()) : time(new Date(t).toISOString())}
        </text>
      ))}
    </svg>
  )
}

const STATE_CLASS: Record<string, string> = { RUN: 'st-run', STOP: 'st-stop', BREAK: 'st-break', NO_SIGNAL: 'st-unknown' }

/** Лента состояний. Неизвестность (нет связи) отличается штриховкой и подписью, а не только цветом. */
export function StateBar({
  states,
  start,
  end,
  highlight,
  showTimes = false,
  height = 22,
}: {
  states: StateRow[]
  start: string
  end: string
  highlight?: string
  showTimes?: boolean
  height?: number
}) {
  const {ref, width: W} = usePlotWidth()
  const pid = useId().replace(/:/g, '')
  const x0 = ms(start)
  const x1 = ms(end)
  const sx = (t: number) => ((Math.min(Math.max(t, x0), x1) - x0) / (x1 - x0)) * W
  const visible = states.filter((s) => ms(s.end) > x0 && ms(s.start) < x1)
  const H = height + (showTimes ? 18 : 0)
  return (
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="statebar" role="img" aria-label="Ход смены по состояниям">
      <defs>
        <pattern id={`hatch-${pid}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" fill="#ECEDE8" />
          <line x1="0" y1="0" x2="0" y2="6" stroke="#9A9D98" strokeWidth="2" />
        </pattern>
      </defs>
      {visible.map((s) => {
        const xa = sx(ms(s.start)) + 1.5
        const xb = sx(ms(s.end)) - 1.5
        return (
          <rect
            key={s.record_id}
            x={xa}
            y={0}
            width={Math.max(1, xb - xa)}
            height={height}
            rx={5}
            className={`${STATE_CLASS[s.state] ?? ''}${highlight === s.record_id ? ' hl' : ''}`}
            fill={s.state === 'NO_SIGNAL' ? `url(#hatch-${pid})` : undefined}
          >
            <title>{`${STATE_TITLES[s.state] ?? s.state} ${range(s.start, s.end)}`}</title>
          </rect>
        )
      })}
      {showTimes &&
        Array.from(new Set(visible.flatMap((s) => [s.start, s.end])))
          .filter((t) => ms(t) >= x0 && ms(t) <= x1)
          .filter((t, i, arr) => i === 0 || i === arr.length - 1 || (sx(ms(t)) - sx(ms(arr[i-1])) >= 50 && W - sx(ms(t)) >= 50 && sx(ms(t)) >= 50))
          .map((t, i, arr) => (
            <text key={t} x={sx(ms(t))} y={H - 3} className="tick" textAnchor={i === 0 ? 'start' : i === arr.length - 1 ? 'end' : 'middle'}>
              {time(t)}
            </text>
          ))}
    </svg>
  )
}

export function StateLegend({ withUnknown }: { withUnknown: boolean }) {
  return (
    <div className="legend">
      <span>
        <i className="sw st-run" /> Работа
      </span>
      <span>
        <i className="sw st-stop" /> Остановка
      </span>
      <span>
        <i className="sw st-break" /> Перерыв
      </span>
      {withUnknown && (
        <span>
          <i className="sw sw-hatch" /> Нет связи (неизвестно)
        </span>
      )}
    </div>
  )
}

/** Накопленный произведённый объём по циклам и задание по годным. */
export function OutputChart({ a }: { a: Analysis }) {
  const {ref, width: W} = usePlotWidth()
  const H = W < 420 ? 180 : 210
  const pad = { l: 52, r: 12, t: 12, b: 26 }
  const x0 = ms(a.context.start)
  const x1 = ms(a.context.end)
  const target = a.metrics.target_good
  const total = a.cycles.reduce((s, c) => s + c.produced, 0)
  const yMax = Math.max(1, target, total) * 1.08
  const sx = (t: number) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r)
  const sy = (v: number) => pad.t + (1 - v / yMax) * (H - pad.t - pad.b)
  let acc = 0
  let d = `M${sx(x0)},${sy(0)}`
  for (const c of a.cycles) {
    acc += c.produced
    d += `H${sx(ms(c.end)).toFixed(1)}V${sy(acc).toFixed(1)}`
  }
  return (
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Накопленный выпуск за смену">
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={sy(target)} y2={sy(target)} className="ideal-line" />
      <text x={pad.l + 6} y={sy(target) - 6} className="tick">
        Задание · {int(target)} годных
      </text>
      {Array.from(new Set([0, Math.round(yMax / 2 / 100) * 100])).map((v) => (
        <text key={v} x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
          {int(v)}
        </text>
      ))}
      <path d={d} className="cycle-line" />
      <text x={sx(x1) - 4} y={sy(acc) - 8} textAnchor="end" className="tick strong">
        {int(acc)} шт произведено
      </text>
      {hourTicks(x0, x1).map((t) => (
        <text key={t} x={sx(t)} y={H - 6} textAnchor="middle" className="tick">
          {time(new Date(t).toISOString())}
        </text>
      ))}
    </svg>
  )
}
