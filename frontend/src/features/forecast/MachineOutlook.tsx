/**
 * Прогноз работы станка — верх вкладки «Прогноз»: сколько годных ожидать в следующую смену по фактическим
 * сменам каждого станка. Данные: `GET /outlook?source=` (app/reporting/machine_outlook.py; модель — та же
 * baseline-trend-v1, что в прогонах сценариев). Все числа считает сервер, здесь — отрисовка.
 * План следующей смены — допущение сервера (`next.assumed`): он подписан, а не выдан за расписание.
 */
import { Link } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { date, fulfillmentPercent, int } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { useChartWidth } from '../charts/useChartWidth'
import { PageState } from '../common'

import { MachineForecastCard } from './MachineForecastCard'
import type { MachineOutlookData } from './outlookTypes'

const H = 170
const PAD = { l: 52, r: 16, t: 12, b: 28 }

/** Направление тренда словами: числа наклона на карточке не нужны, важен знак и что он значит. */
function trendText(slope: number): string {
  if (Math.abs(slope) < 1) return 'выпуск держится ровно'
  return slope > 0 ? 'выпуск растёт от смены к смене' : 'выпуск снижается от смены к смене'
}

/** Мини-график: годные по сменам (полые — неполные смены), пунктир — задание, справа — прогноз с диапазоном. */
function OutlookChart({ m }: { m: MachineOutlookData }) {
  const [svgRef, width] = useChartWidth(520)
  const pts = m.history
  const f = m.forecast
  const values = [
    ...pts.flatMap((p) => [p.good ?? 0, p.target_good]),
    ...(f ? [f.range_high, f.range_low] : []),
    m.next?.target_good ?? 0,
  ]
  const top = Math.max(...values, 1) * 1.08
  const bottom = Math.min(...values.filter((v) => v > 0)) * 0.9
  const n = pts.length + 1 // последняя позиция — следующая смена
  const plotWidth = width - PAD.l - PAD.r
  const x = (i: number) => PAD.l + (n < 2 ? 0.5 : i / (n - 1)) * plotWidth
  const y = (v: number) => PAD.t + (1 - (v - bottom) / (top - bottom || 1)) * (H - PAD.t - PAD.b)
  const fx = x(pts.length)
  let d = ''
  let pen = false
  pts.forEach((p, i) => {
    // неполная смена — разрыв линии: её выпуск известен лишь частично
    if (p.good === null || !p.complete) {
      pen = false
      return
    }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.good).toFixed(1)} `
    pen = true
  })
  const target = m.next?.target_good ?? pts[pts.length - 1]?.target_good
  return (
    <svg
      ref={svgRef}
      className="outlook-chart"
      viewBox={`0 0 ${width} ${H}`}
      role="img"
      aria-label={`Годные ${m.machine} по сменам и прогноз`}
    >
      {target !== undefined && (
        <>
          <line className="outlook-target" x1={PAD.l} x2={width - PAD.r} y1={y(target)} y2={y(target)} />
          <text className="outlook-tick" x={PAD.l - 6} y={y(target) + 4} textAnchor="end">
            {int(target)}
          </text>
        </>
      )}
      <path className="outlook-line" d={d.trim()} />
      {pts.map((p, i) => (
        <g key={p.shift_id}>
          <title>{`${p.shift} · ${date(p.date)}: ${p.good === null ? 'годные неизвестны' : `${int(p.good)} годных`}${
            p.complete ? '' : ' (смена неполная — в прогноз не входит)'
          }`}</title>
          {p.good !== null && (
            <circle className={`outlook-dot${p.complete ? '' : ' incomplete'}`} cx={x(i)} cy={y(p.good)} r={5} />
          )}
          <text className="outlook-tick" x={x(i)} y={H - 8} textAnchor="middle">
            {p.shift}
          </text>
        </g>
      ))}
      {f && (
        <g>
          <title>{`Прогноз на следующую смену: ${int(f.predicted_good)} годных, диапазон ${int(f.range_low)}–${int(
            f.range_high,
          )}`}</title>
          <line className="outlook-range" x1={fx} x2={fx} y1={y(f.range_low)} y2={y(f.range_high)} />
          <line className="outlook-range" x1={fx - 8} x2={fx + 8} y1={y(f.range_low)} y2={y(f.range_low)} />
          <line className="outlook-range" x1={fx - 8} x2={fx + 8} y1={y(f.range_high)} y2={y(f.range_high)} />
          <circle className="outlook-forecast" cx={fx} cy={y(f.predicted_good)} r={7} />
          <text className="outlook-tick strong" x={fx} y={H - 8} textAnchor="middle">
            след.
          </text>
        </g>
      )}
    </svg>
  )
}

function MachineCard({ m, source }: { m: MachineOutlookData; source: string }) {
  const f = m.forecast
  const below = f?.fulfillment != null && f.fulfillment < 1
  return (
    <article className="outlook-card" aria-label={`Подробный прогноз ${m.machine}`}>
      <header>
        <h3>
          {m.machine} <span className="muted small">· {m.product}</span>
        </h3>
        <Link className="link small" to={`/machines/${encodeURIComponent(m.machine)}${qs({ source })}`}>
          История станка
        </Link>
      </header>
      {f && m.next ? (
        <>
          <div className="outlook-figures">
            <div>
              <span className="kpi-label">Ожидаем годных</span>
              <b className="kpi-value">{int(f.predicted_good)}</b>
              <span className="kpi-sub">
                диапазон {int(f.range_low)}–{int(f.range_high)} шт
              </span>
            </div>
            <div className={below ? 'warm' : undefined}>
              <span className="kpi-label">Выполнение задания</span>
              <b className="kpi-value">{fulfillmentPercent(f.fulfillment)}</b>
              <span className="kpi-sub">
                от {fulfillmentPercent(f.fulfillment_low)} до {fulfillmentPercent(f.fulfillment_high)}
              </span>
            </div>
          </div>
          <p className="muted small">
            Следующая смена {date(m.next.date)}, задание {int(m.next.target_good)} шт — допущение: как у последней смены
            станка. По {f.n_observations} полным сменам: {trendText(f.slope_per_shift)}.
            {f.excluded_incomplete.length > 0 && ` Неполные смены (${f.excluded_incomplete.join(', ')}) не учтены.`}
          </p>
        </>
      ) : (
        <p className="muted">{m.reason}</p>
      )}
      <OutlookChart m={m} />
    </article>
  )
}

export function MachineOutlook({ org, source }: { org: string; source: string }) {
  const { data, error, reload } = useAsync(
    () => api.get<{ source: string; machines: MachineOutlookData[] }>(orgUrl(org, `/outlook${qs({ source })}`)),
    [org, source],
  )
  const machines = data?.machines ?? []
  const firstPlan = machines[0]?.next
  const sharedPlan =
    firstPlan && machines.every(({ next }) => next?.date === firstPlan.date && next.assumed === firstPlan.assumed)
      ? firstPlan
      : null
  return (
    <section className="panel" aria-labelledby="outlook-title">
      <h2 id="outlook-title">Прогноз на следующую смену</h2>
      {sharedPlan && (
        <p className="muted forecast-plan-note">
          {date(sharedPlan.date)}
          {sharedPlan.assumed && ' · План принят по последней смене'}
        </p>
      )}
      {data ? (
        machines.length ? (
          <>
            <div className="forecast-card-grid">
              {machines.map((m) => (
                <MachineForecastCard key={m.machine} machine={m} source={source} showPlanDate={!sharedPlan} />
              ))}
            </div>
            <details className="forecast-shift-details">
              <summary>Подробный прогноз по сменам</summary>
              <div className="outlook-grid">
                {machines.map((m) => (
                  <MachineCard key={m.machine} m={m} source={source} />
                ))}
              </div>
            </details>
          </>
        ) : (
          <p className="muted">В источнике нет смен доступных станков.</p>
        )
      ) : (
        <PageState error={error} onRetry={() => void reload()} />
      )}
    </section>
  )
}
