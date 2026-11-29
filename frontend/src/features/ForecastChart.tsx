import { int } from '../shared/format'
import type { ForecastInfo, ForecastView } from '../shared/types'

const W = 860
const H = 300

const shortDate = (d: string) => {
  const [, mm, dd] = d.split('-')
  const months = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']
  return `${Number(dd)} ${months[Number(mm) - 1]}`
}

export interface ChartDay {
  shift: string
  date: string
}

/**
 * Тёмный график годных по сменам: наблюдения (только уже наступившие смены), выпущенные прогнозы с диапазоном,
 * факт целевой смены после проверки. Будущие смены показаны только как ось расписания, без значений.
 */
export function ForecastChart({
  days,
  view,
  target,
  highlight,
}: {
  days: ChartDay[]
  view: ForecastView
  target: number
  highlight?: string | null
}) {
  const pad = { l: 56, r: 16, t: 30, b: 34 }
  const idx = new Map(days.map((d, i) => [d.shift, i]))
  const values: number[] = [target]
  view.observations.forEach((o) => o.good != null && values.push(o.good))
  view.forecasts.forEach((f) => values.push(f.range_low, f.range_high))
  const lo = Math.floor((Math.min(...values) * 0.95) / 100) * 100
  const hi = Math.ceil((Math.max(...values) * 1.03) / 100) * 100
  const n = Math.max(days.length - 1, 1)
  const sx = (i: number) => pad.l + (i / n) * (W - pad.l - pad.r)
  const sy = (v: number) => pad.t + (1 - (v - lo) / (hi - lo || 1)) * (H - pad.t - pad.b)
  const complete = view.observations.filter((o) => o.complete && o.good != null)
  const linePts = complete.map((o) => `${sx(idx.get(o.shift) ?? 0).toFixed(1)},${sy(o.good!).toFixed(1)}`).join(' ')
  const nowIdx = view.observations.length ? (idx.get(view.observations[view.observations.length - 1].shift) ?? 0) : null
  const step = Math.max(1, Math.round(days.length / 6))
  const ticks: number[] = []
  for (let v = lo; v <= hi; v += (hi - lo) / 5) ticks.push(Math.round(v))

  // диапазоны всех выпущенных прогнозов — полоса по целевым сменам
  const fs = [...view.forecasts].sort((a, b) => (idx.get(a.target_shift) ?? 0) - (idx.get(b.target_shift) ?? 0))
  const band =
    fs.length > 0
      ? fs.map((f) => `${sx(idx.get(f.target_shift) ?? 0).toFixed(1)},${sy(f.range_high).toFixed(1)}`).join(' ') +
        ' ' +
        [...fs]
          .reverse()
          .map((f) => `${sx(idx.get(f.target_shift) ?? 0).toFixed(1)},${sy(f.range_low).toFixed(1)}`)
          .join(' ')
      : ''

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="fchart"
      role="img"
      aria-label="Годные изделия по сменам: наблюдения и прогноз"
    >
      {ticks.map((v) => (
        <g key={v}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(v)} y2={sy(v)} className="grid" />
          <text x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
            {int(v)}
          </text>
        </g>
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={sy(target)} y2={sy(target)} className="plan" />
      <text x={W - pad.r - 4} y={sy(target) - 6} textAnchor="end" className="tick">
        План {int(target)}
      </text>
      {fs.length > 1 && <polygon points={band} className="band" />}
      {fs.length === 1 && (
        <rect
          x={sx(idx.get(fs[0].target_shift) ?? 0) - 8}
          y={sy(fs[0].range_high)}
          width={16}
          height={sy(fs[0].range_low) - sy(fs[0].range_high)}
          rx={4}
          className="band"
        />
      )}
      {nowIdx !== null && (
        <g>
          <line x1={sx(nowIdx)} x2={sx(nowIdx)} y1={pad.t - 6} y2={H - pad.b} className="now" />
          <rect x={sx(nowIdx) - 34} y={4} width={68} height={20} rx={10} className="now-pill" />
          <text x={sx(nowIdx)} y={18} textAnchor="middle" className="now-text">
            Сейчас
          </text>
        </g>
      )}
      {complete.length > 1 && <polyline points={linePts} className="obs" />}
      {view.observations.map((o) =>
        o.good == null ? null : (
          <circle
            key={o.shift}
            cx={sx(idx.get(o.shift) ?? 0)}
            cy={sy(o.good)}
            r={o.complete ? 3 : 4}
            className={o.complete ? 'obs-dot' : 'obs-partial'}
          >
            <title>{`${o.shift}: ${int(o.good)} годных${o.complete ? '' : ' (только наблюдаемая часть — неполные данные)'}`}</title>
          </circle>
        ),
      )}
      {fs.map((f) => (
        <ForecastMark key={f.id} f={f} x={sx(idx.get(f.target_shift) ?? 0)} sy={sy} hl={highlight === f.id} />
      ))}
      {days.map((d, i) =>
        i % step === 0 || i === days.length - 1 ? (
          <text key={d.shift} x={sx(i)} y={H - 10} textAnchor="middle" className="tick">
            {shortDate(d.date)}
          </text>
        ) : null,
      )}
    </svg>
  )
}

function ForecastMark({ f, x, sy, hl }: { f: ForecastInfo; x: number; sy: (v: number) => number; hl: boolean }) {
  return (
    <g>
      <line x1={x} x2={x} y1={sy(f.range_high)} y2={sy(f.range_low)} className="range-tick" />
      <circle cx={x} cy={sy(f.predicted_good)} r={hl ? 7 : 5} className={`fc-dot${hl ? ' hl' : ''}`}>
        <title>{`Прогноз ${f.target_shift}: ${int(f.predicted_good)} (${int(f.range_low)}–${int(f.range_high)})`}</title>
      </circle>
      {f.evaluation?.status === 'evaluated' && f.evaluation.actual_good != null && (
        <circle cx={x} cy={sy(f.evaluation.actual_good)} r={4} className="fact-dot">
          <title>{`Факт ${f.target_shift}: ${int(f.evaluation.actual_good)}`}</title>
        </circle>
      )}
    </g>
  )
}

export function ForecastLegend() {
  return (
    <div className="flegend">
      <span>
        <i className="lg-obs" /> Наблюдения (полные смены)
      </span>
      <span>
        <i className="lg-fc" /> Прогноз
      </span>
      <span>
        <i className="lg-band" /> Диапазон по разбросу истории
      </span>
      <span>
        <i className="lg-fact" /> Факт после проверки
      </span>
      <span>
        <i className="lg-partial" /> Неполная смена
      </span>
    </div>
  )
}
