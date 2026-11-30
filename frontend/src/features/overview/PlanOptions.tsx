/** Сценарная оценка двух вариантов одной смены. Оба результата приходят из одного отчёта backend. */
import { useState, type FormEvent } from 'react'
import { api, orgUrl } from '../../shared/api'
import { int, minutes, pct } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import type { Analysis } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { PageState } from '../common'

type Condition = { stop_percent: number; pace_percent: number }
interface Result extends Condition {
  recovered_stop_seconds: number
  target_cycle_s: number | null
  produced: number
  good: number
  remaining_good: number
}
interface Report {
  target_good: number
  original_good: number
  ideal_cycle_s: number
  active_cavities: number
  confirmed_stop_seconds: number
  good_share: number
  slow_cycle_s: number | null
  variants: [Result, Result]
}
const initial: Condition[] = [
  { stop_percent: 0, pace_percent: 0 },
  { stop_percent: 50, pace_percent: 100 },
]

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 })
const rows: [string, (v: Result) => string][] = [
  ['Возврат простоя', (v) => `${v.stop_percent}% · ${minutes(v.recovered_stop_seconds)}`],
  ['Снижение замедления', (v) => `${v.pace_percent}%`],
  ['Цикл на медленных участках', (v) => (v.target_cycle_s == null ? '—' : `${number.format(v.target_cycle_s)} с`)],
  ['Выпуск, шт', (v) => number.format(v.produced)],
  ['Годные изделия, шт', (v) => number.format(v.good)],
  [
    'Осталось до плана, шт',
    (v) => (v.remaining_good > 0 && v.remaining_good < 0.01 ? '< 0,01' : number.format(v.remaining_good)),
  ],
]

function Comparison({ context }: { context: Analysis['context'] }) {
  const [conditions, setConditions] = useState(initial)
  const { data, loading, error, reload } = useAsync(
    () =>
      api.post<Report>(orgUrl(context.organization, `/shifts/${context.shift_id}/plan-options`), {
        variants: conditions,
      }),
    [context.organization, context.shift_id, conditions],
  )
  function apply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    setConditions(
      initial.map((_, i) => ({
        stop_percent: Number(form.get(`stop-${i}`)),
        pace_percent: Number(form.get(`pace-${i}`)),
      })),
    )
  }
  return (
    <>
      <form onSubmit={apply}>
        <div className="grid-2">
          {initial.map((value, i) => (
            <fieldset key={i}>
              <legend>Вариант {i + 1}</legend>
              <label>
                Вернуть подтверждённый простой, %{' '}
                <input
                  name={`stop-${i}`}
                  type="number"
                  min="0"
                  max="100"
                  step="any"
                  required
                  defaultValue={value.stop_percent}
                />
              </label>
              <label>
                Сократить превышение цикла над нормативом, %{' '}
                <input
                  name={`pace-${i}`}
                  type="number"
                  min="0"
                  max="100"
                  step="any"
                  required
                  defaultValue={value.pace_percent}
                />
              </label>
            </fieldset>
          ))}
        </div>
        <button className="btn btn-ghost" type="submit" disabled={loading}>
          Рассчитать варианты
        </button>
      </form>
      {loading || error || !data ? (
        <PageState error={loading ? null : error} onRetry={() => reload()} />
      ) : (
        <>
          <p>
            Задание — {int(data.target_good)} шт, факт — {int(data.original_good)} годных. Подтверждённый простой —{' '}
            {minutes(data.confirmed_stop_seconds)}.
          </p>
          <p className="muted">
            Возвращённое время используется при нормативном цикле {data.ideal_cycle_s} с. Гнёзд — {data.active_cavities}
            , доля годных — {pct(data.good_share)}.{' '}
            {data.slow_cycle_s == null
              ? 'Участков замедления в плановом времени нет.'
              : `Средний цикл на медленных участках — ${number.format(data.slow_cycle_s)} с.`}
          </p>
          <table className="table compact">
            <caption>Сценарная оценка выпуска</caption>
            <thead>
              <tr>
                <th>Показатель</th>
                <th>Вариант 1</th>
                <th>Вариант 2</th>
              </tr>
            </thead>
            <tbody>
              {/* good и remaining_good считает backend по циклам, подтверждённым STOP и сводке ОТК. */}
              {rows.map(([title, format]) => (
                <tr key={title}>
                  <th scope="row">{title}</th>
                  {data.variants.map((v, i) => (
                    <td className="num" key={i}>
                      {format(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </>
  )
}

export function PlanOptions({ analysis }: { analysis: Analysis }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="history plan-options" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Сравнить варианты выполнения плана</summary>
      {open &&
        (analysis.metrics.complete ? (
          <Comparison context={analysis.context} />
        ) : (
          <p>
            Для сценарной оценки нужны полные данные смены.{' '}
            {analysis.metrics.incomplete_reasons.map(incompleteTitle).join(', ')}.
          </p>
        ))}
    </details>
  )
}
