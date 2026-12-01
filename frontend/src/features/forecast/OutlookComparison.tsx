/** Сравнение выпуска станков и подробный просмотр смен по данным прогноза. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, fulfillmentPercent, int } from '../../shared/format'
import type { MachineOutlookData } from './outlookTypes'

/** У каждой смены своя отметка плана. Неполный выпуск подписан отдельно от полных итогов. */
function OutputHistory({ m, source }: { m: MachineOutlookData; source: string }) {
  const [active, setActive] = useState<string | null>(null)
  const f = m.forecast
  const rows = m.history.slice(-8).map((p) => ({
    id: p.shift_id,
    label: p.shift,
    date: p.date,
    good: p.good,
    target: p.target_good,
    partial: !p.complete,
    forecast: false,
  }))
  if (f && m.next)
    rows.push({
      id: 'next',
      label: 'Прогноз',
      date: m.next.date,
      good: f.predicted_good,
      target: m.next.target_good,
      partial: false,
      forecast: true,
    })
  const selected = rows.find((r) => r.id === active) ?? rows[rows.length - 1]
  const max = Math.max(1, f?.range_high ?? 0, ...rows.map((r) => Math.max(r.good ?? 0, r.target))) * 1.05
  const width = (value: number) => `${(100 * value) / max}%`
  return (
    <section className="outlook-history" aria-label={`Выпуск по сменам ${m.machine}`}>
      <div className="panel-head">
        <h3>Выпуск по сменам · {m.machine}</h3>
        <Link className="link" to={`/machines/${encodeURIComponent(m.machine)}${qs({ source })}`}>
          История станка
        </Link>
      </div>
      {m.reason && <p>{m.reason}</p>}
      {selected && (
        <>
          <div className="outlook-history-layout">
            <div>
              <p className="muted small">
                Годные изделия, шт · вертикальная черта — задание смены{m.history.length > 8 && ' · последние 8 смен'}
              </p>
              {rows.map((r) => (
                <button
                  type="button"
                  key={r.id}
                  className={`outlook-bar-row${r.forecast ? ' predicted' : ''}`}
                  aria-pressed={selected.id === r.id}
                  onPointerEnter={() => setActive(r.id)}
                  onFocus={() => setActive(r.id)}
                  onClick={() => setActive(r.id)}
                >
                  <span>{r.label}</span>
                  <span className="outlook-track" aria-hidden="true">
                    {r.good !== null && <i className={r.partial ? 'partial' : ''} style={{ width: width(r.good) }} />}
                    {r.forecast && f && (
                      <i
                        className="outlook-interval"
                        style={{ left: width(f.range_low), width: width(f.range_high - f.range_low) }}
                      />
                    )}
                    <i className="outlook-mark" style={{ left: width(r.target) }} />
                  </span>
                  <span>
                    {r.partial ? 'частично · ' : ''}
                    {int(r.good)}
                  </span>
                </button>
              ))}
            </div>
            <div className="outlook-readout">
              <span className="muted small">
                {selected.forecast ? 'Следующая смена' : 'Смена ' + selected.label} · {date(selected.date)}
              </span>
              <strong>{int(selected.good)} шт</strong>
              <span>
                {selected.forecast
                  ? 'Ожидаемый выпуск'
                  : selected.partial
                    ? 'Только учтённая часть выпуска'
                    : 'Фактический выпуск'}
              </span>
              <span>Задание · {int(selected.target)} шт</span>
              {selected.forecast && f && (
                <span>
                  Диапазон · {int(f.range_low)}–{int(f.range_high)} шт
                </span>
              )}
              {selected.partial && <span>Смена исключена из расчёта прогноза.</span>}
            </div>
          </div>
          {f && (
            <p className="muted small">
              Прогноз рассчитан по сопоставимым полным сменам ({f.n_observations}). Диапазон учитывает разброс выпуска в
              истории.
              {f.excluded_incomplete.length > 0 && ` Исключены неполные смены: ${f.excluded_incomplete.join(', ')}.`}
            </p>
          )}
        </>
      )}
    </section>
  )
}

export function OutlookComparison({ machines, source }: { machines: MachineOutlookData[]; source: string }) {
  const [selected, setSelected] = useState(machines[0].machine)
  const active = machines.find((m) => m.machine === selected) ?? machines[0]
  return (
    <>
      <div className="summary-scroll">
        <table className="table outlook-comparison" aria-label="Прогноз выпуска по станкам">
          <thead>
            <tr>
              <th>Станок</th>
              <th>Прогноз, шт</th>
              <th>Задание, шт</th>
              <th>Выполнение</th>
              <th>Диапазон, шт</th>
              <th>Следующая смена</th>
            </tr>
          </thead>
          <tbody>
            {machines.map((m) => (
              <tr key={m.machine} className={active.machine === m.machine ? 'selected' : ''}>
                <td>
                  <button
                    className="btn"
                    type="button"
                    aria-pressed={active.machine === m.machine}
                    onClick={() => setSelected(m.machine)}
                  >
                    {m.machine}
                  </button>
                  <div className="muted small">{m.product}</div>
                </td>
                {/* /outlook: модель по годным из сводок ОТК. Выполнение — прогноз к заданию следующей смены, считает сервер. */}
                <td>
                  <strong>{int(m.forecast?.predicted_good)}</strong>
                </td>
                <td>{int(m.next?.target_good)}</td>
                <td>
                  <b>{fulfillmentPercent(m.forecast?.fulfillment ?? null)}</b>
                  {m.forecast?.fulfillment != null && (
                    <div className="small">
                      {m.forecast.fulfillment < 1
                        ? 'Ниже задания'
                        : m.forecast.fulfillment === 1
                          ? 'По заданию'
                          : 'Выше задания'}
                    </div>
                  )}
                </td>
                <td>{m.forecast ? `${int(m.forecast.range_low)}–${int(m.forecast.range_high)}` : '—'}</td>
                <td>{m.next ? date(m.next.date) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {machines.some((m) => m.next?.assumed) && (
        <p className="muted small">Для расчёта принято задание последней смены каждого станка.</p>
      )}
      <OutputHistory key={active.machine} m={active} source={source} />
    </>
  )
}
