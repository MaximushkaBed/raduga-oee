/**
 * Блоки дашборда «Аналитика»: ряд KPI, причины остановок (Pareto), когда стоим (тепловая карта по часам
 * смены), тренд по сменам и карточки станков. Порядок на экране — «что не так → почему → когда → где»
 * (правила дашбордов: Few, NN/g, IBCS). Числа — из `GET analytics/dashboard`, здесь только отрисовка.
 * Количества показаны длиной и положением, цвет — статус: красный только там, где нужно действие.
 */
import type { CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, fulfillmentPercent, minutes, pct } from '../../shared/format'
import { plural } from '../../shared/plural'
import { useChartWidth } from '../charts/useChartWidth'
import { findingText } from '../machine/history'
import {
  byMachine,
  cellMinutes,
  downtimeNote,
  heatMax,
  machineGroups,
  heatStrength,
  ORIGIN_LABEL,
  paretoHeadline,
  shiftLabel,
  type AnalyticsDashboard,
  type DashboardCause,
  type DashboardMachine,
  type DashboardShift,
  type DashboardTotals,
} from './dashboard'

const shiftUrl = (id: string, source: string) => `/shifts/${encodeURIComponent(id)}${qs({ source })}`

/** Ряд KPI: всё ли в порядке за период. Неизвестное — «—» с пояснением, а не 0. */
export function DashboardKpis({ totals: t }: { totals: DashboardTotals }) {
  const excluded = t.shifts - t.complete_shifts
  return (
    <section className="kpis dash-kpis" aria-label="Итоги периода">
      {/* totals.oee = сумма (OEE смены × её плановое время) / сумма планового времени полных смен.
          Годные берутся из quality_summaries, плановое время и норматив цикла — из shifts. */}
      <div className="kpi">
        <span className="kpi-label">OEE</span>
        <b className="kpi-value">{pct(t.oee)}</b>
        <span className="kpi-sub">
          по {t.complete_shifts} {plural(t.complete_shifts, 'полной смене', 'полным сменам', 'полным сменам')}
          {excluded > 0 && ` · ${excluded} без итога`}
        </span>
      </div>
      {/* totals.fulfillment — сумма годных к сумме заданий полных смен (quality_summaries, shifts.target_good) */}
      <div className={`kpi${t.fulfillment !== null && t.fulfillment < 1 ? ' kpi-warm' : ''}`}>
        <span className="kpi-label">Выполнение задания</span>
        <b className="kpi-value">{fulfillmentPercent(t.fulfillment)}</b>
        <span className="kpi-sub">годные к заданию</span>
      </div>
      {/* totals.stop_seconds суммирует длительности STOP из state_observations в пределах планового времени всех смен.
          Сервер вычитает пересечения с перерывами из planned_breaks. */}
      <div className="kpi">
        <span className="kpi-label">Простой</span>
        <b className="kpi-value">{minutes(t.stop_seconds)}</b>
        <span className="kpi-sub">{downtimeNote(t, minutes)}</span>
      </div>
      {/* totals.reject_share — брак к выпуску полных смен (quality_summaries) */}
      <div className="kpi">
        <span className="kpi-label">Брак</span>
        <b className="kpi-value">{pct(t.reject_share, 1)}</b>
        <span className="kpi-sub">от выпуска</span>
      </div>
      {/* totals.no_signal_seconds — NO_SIGNAL: состояние неизвестно, в простой не входит */}
      <div className="kpi">
        <span className="kpi-label">Без связи</span>
        <b className="kpi-value">{minutes(t.no_signal_seconds)}</b>
        <span className="kpi-sub">
          {t.no_signal_seconds > 0 ? 'что было — неизвестно' : 'потерь связи не зарегистрировано'}
        </span>
      </div>
    </section>
  )
}

/** Причины по убыванию минут: полоса и процент показывают одну долю общего простоя из API. */
export function CausePareto({
  items,
  source,
  machine,
}: {
  items: DashboardCause[]
  source: string
  machine: string | null
}) {
  return (
    <section className="panel" aria-labelledby="dash-causes">
      <h2 id="dash-causes">{paretoHeadline(items)}</h2>
      <p className="muted small">Длина полосы показывает долю причины в общем простое за выбранный период.</p>
      {items.length === 0 ? (
        <p className="muted">За период остановок не было.</p>
      ) : (
        <ul className="dash-pareto">
          {items.map((c) => (
            <li key={`${c.category}-${c.origin}`} className={`dash-cause origin-${c.origin}`}>
              <span className="dash-cause-name">
                <b>{c.title}</b>
                <span className="muted small">{ORIGIN_LABEL[c.origin]}</span>
              </span>
              <span className="dash-bar" aria-hidden="true">
                {c.share !== null && <i style={{ width: `${100 * c.share}%` }} />}
              </span>
              <span className="dash-cause-value">
                <b>{minutes(c.seconds)}</b>
                <span className="muted small cause-share">{pct(c.share)}</span>{' '}
                <span className="muted small cause-count">
                  · {c.events} {plural(c.events, 'случай', 'случая', 'случаев')}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {/* неразобранный простой — повод к действию: ведём в очередь мастера */}
      {items.some((c) => c.origin === 'unreviewed') && (
        <Link className="btn btn-primary dash-cta" to={`/events${qs({ source, machine, status: 'pending' })}`}>
          Разобрать остановки
        </Link>
      )}
    </section>
  )
}

/**
 * Когда стоим: строка — смена, столбец — час от начала смены, насыщенность — минуты простоя.
 * Шкала общая для всей карты. «Без связи» заштриховано: там неизвестно, а не «не стояли».
 */
export function StopHeatmap({ board, source }: { board: AnalyticsDashboard; source: string }) {
  const max = heatMax(board.shifts)
  const hours = Array.from({ length: board.hours }, (_, i) => i + 1)
  return (
    <section className="panel" aria-labelledby="dash-heat">
      <h2 id="dash-heat">Когда случаются остановки</h2>
      <p className="muted small">
        Минуты простоя по часам от начала смены. Тёмная колонка — остановки повторяются в одно и то же время смены.
      </p>
      <div className="dash-heat-scroll">
        <table className="dash-heat">
          <caption className="sr-only">Минуты простоя по часам смены</caption>
          <thead>
            <tr>
              <th scope="col">Смена</th>
              {hours.map((h) => (
                <th key={h} scope="col">
                  {h} ч
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {byMachine(board.shifts).map((s) => (
              <tr key={s.shift_id}>
                <th scope="row">
                  <Link to={shiftUrl(s.shift_id, source)}>{shiftLabel(s)}</Link>
                  <span className="muted small"> · {date(s.date)}</span>
                </th>
                {hours.map((h) => {
                  const stop = s.stop_by_hour[h - 1] ?? 0
                  const gap = (s.no_signal_by_hour[h - 1] ?? 0) > 0
                  const observed =
                    stop > 0 ? `простой ${minutes(stop)}` : gap ? 'простой не зарегистрирован' : 'без простоя'
                  const title = `${s.shift}, ${h}-й час: ${observed}${
                    gap ? `, без связи ${minutes(s.no_signal_by_hour[h - 1])}` : ''
                  }`
                  return (
                    <td
                      key={h}
                      className={`dash-heat-cell${gap ? ' no-signal' : ''}`}
                      style={{ '--strength': heatStrength(stop, max) } as CSSProperties}
                      title={title}
                    >
                      <span className="sr-only">{title}</span>
                      {stop > 0 && <span aria-hidden="true">{cellMinutes(stop)}</span>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small dash-legend">
        <i className="dash-swatch" /> минуты простоя (число в ячейке) · <i className="dash-swatch no-signal" /> без
        связи — неизвестно
      </p>
    </section>
  )
}

const H = 150
const PAD = { l: 44, r: 25, t: 10, b: 26 }

/** Линии OEE и выполнения одного станка по его сменам. Смена без итога — разрыв, а не провал в ноль. */
function TrendChart({ machine, shifts, top }: { machine: string; shifts: DashboardShift[]; top: number }) {
  const [chartRef, width] = useChartWidth(720)
  const plotWidth = width - PAD.l - PAD.r
  const labelStep = Math.max(1, Math.ceil((shifts.length - 1) / Math.max(1, Math.floor(plotWidth / 48))))
  const x = (i: number) => PAD.l + (shifts.length < 2 ? 0.5 : i / (shifts.length - 1)) * plotWidth
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b)
  const line = (key: 'oee' | 'fulfillment') => {
    let d = ''
    let pen = false
    shifts.forEach((s, i) => {
      const v = s[key]
      if (v === null) {
        pen = false
        return
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)} `
      pen = true
    })
    return d.trim()
  }
  const ticks = [0, 0.5, 1]
  return (
    <figure className="dash-trend-machine">
      <figcaption>{machine}</figcaption>
      {/* картинка без интерактива: смены открываются из тепловой карты и карточек станков */}
      <svg
        className="dash-trend"
        ref={chartRef}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label={`OEE и выполнение ${machine} по сменам`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="dash-grid" x1={PAD.l} x2={width - PAD.r} y1={y(t)} y2={y(t)} />
            <text className="dash-tick" x={PAD.l - 6} y={y(t) + 4} textAnchor="end">
              {pct(t)}
            </text>
          </g>
        ))}
        <line className="dash-target" x1={PAD.l} x2={width - PAD.r} y1={y(1)} y2={y(1)} />
        <path className="dash-line fulfillment" d={line('fulfillment')} />
        <path className="dash-line oee" d={line('oee')} />
        {shifts.map((s, i) => (
          <g key={s.shift_id}>
            <title>{`${shiftLabel(s)}: OEE ${pct(s.oee)}, выполнение ${fulfillmentPercent(s.fulfillment)}`}</title>
            {s.fulfillment !== null && (
              <rect
                className={`dash-dot fulfillment${s.fulfillment < 1 ? ' below' : ''}`}
                x={x(i) - 3.5}
                y={y(s.fulfillment) - 3.5}
                width={7}
                height={7}
              />
            )}
            {s.oee !== null && <circle className="dash-dot oee" cx={x(i)} cy={y(s.oee)} r={4} />}
            {s.oee === null && (
              <text className="dash-tick" x={x(i)} y={H - PAD.b - 4} textAnchor="middle">
                нет итога
              </text>
            )}
            {(i === shifts.length - 1 || (i % labelStep === 0 && shifts.length - 1 - i >= labelStep)) && (
              <text className="dash-xlabel" x={x(i)} y={H - 8} textAnchor="middle">
                {s.shift}
              </text>
            )}
          </g>
        ))}
      </svg>
    </figure>
  )
}

/**
 * Тренд по сменам: становится ли лучше. У каждого станка своя линия в общей шкале (small multiples):
 * одна линия через смены разных станков подряд показала бы скачки между станками, а не изменение во времени.
 */
export function ShiftTrend({ shifts }: { shifts: DashboardShift[] }) {
  const values = shifts.flatMap((s) => [s.oee, s.fulfillment]).filter((v): v is number => v !== null)
  const top = Math.max(1.1, ...values)
  return (
    <section className="panel" aria-labelledby="dash-trend">
      <h2 id="dash-trend">Как менялись смены</h2>
      <p className="muted small">
        OEE и выполнение задания по сменам каждого станка. Пунктир — задание выполнено на 100%. Смена без итога — разрыв
        линии.
      </p>
      {machineGroups(shifts).map(([machine, rows]) => (
        <TrendChart key={machine} machine={machine} shifts={rows} top={top} />
      ))}
      <p className="muted small dash-legend">
        <i className="dash-key oee" /> OEE · <i className="dash-key fulfillment" /> выполнение задания
      </p>
    </section>
  )
}

/** Карточка станка: его итоги, главные причины и повторяющееся время остановок — у одного станка своё. */
function MachineCard({ card: c, source }: { card: DashboardMachine; source: string }) {
  const max = c.top_causes[0]?.seconds ?? 0
  return (
    <article className="dash-machine" aria-label={`Станок ${c.machine}`}>
      <header>
        <h3>{c.machine}</h3>
        <Link className="link small" to={`/machines/${encodeURIComponent(c.machine)}${qs({ source })}`}>
          История станка
        </Link>
      </header>
      <dl className="dash-machine-kpis">
        <div>
          <dt>OEE</dt>
          <dd>{pct(c.oee)}</dd>
        </div>
        <div>
          <dt>Выполнение</dt>
          <dd className={c.fulfillment !== null && c.fulfillment < 1 ? 'warm' : undefined}>
            {fulfillmentPercent(c.fulfillment)}
          </dd>
        </div>
        <div>
          <dt>Простой</dt>
          <dd>{minutes(c.stop_seconds)}</dd>
        </div>
      </dl>
      <h4>Главные причины</h4>
      {c.top_causes.length === 0 ? (
        <p className="muted small">Остановок не было.</p>
      ) : (
        <ul className="dash-mini-causes">
          {c.top_causes.map((cause) => (
            <li key={`${cause.category}-${cause.origin}`} className={`origin-${cause.origin}`}>
              <span>
                {cause.title}
                {cause.origin === 'ai' && <span className="muted small"> · ИИ</span>}
              </span>
              <span className="dash-bar" aria-hidden="true">
                <i style={{ width: `${max ? (100 * cause.seconds) / max : 0}%` }} />
              </span>
              <b>{minutes(cause.seconds)}</b>
            </li>
          ))}
        </ul>
      )}
      <h4>Повторяется по времени</h4>
      {c.findings.length === 0 ? (
        <p className="muted small">Закономерности по часам смены нет.</p>
      ) : (
        <ul className="dash-findings">
          {c.findings.map((f) => (
            <li key={f.state} className={`finding-${f.state}`}>
              {findingText(f)}
            </li>
          ))}
        </ul>
      )}
    </article>
  )
}

export function MachineCards({ cards, source }: { cards: DashboardMachine[]; source: string }) {
  return (
    <section className="panel" aria-labelledby="dash-machines">
      <h2 id="dash-machines">Станки</h2>
      <p className="muted small">У каждого станка свои проблемы: систематическое у одного теряется в общих итогах.</p>
      <div className="dash-machines">
        {cards.map((c) => (
          <MachineCard key={c.machine} card={c} source={source} />
        ))}
      </div>
    </section>
  )
}
