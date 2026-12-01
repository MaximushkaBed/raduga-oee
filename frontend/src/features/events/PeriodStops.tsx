/** Общий список источника и расшифровка строки «Не разобрано» с тем же станком, что в аналитике. */
import { Link, useSearchParams } from 'react-router-dom'
import { Shell } from '../../app/Shell'
import { useSession } from '../../app/session'
import { api, orgUrl, qs } from '../../shared/api'
import { date, minutes, time } from '../../shared/format'
import type { EventRow } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import { Empty, PageState } from '../common'
import { DEFAULT_FILTER, FILTERS, reviewTitle } from './labels'

interface Stop {
  shift_id: string
  shift: string
  machine: string
  start: string
  end: string | null
  event_id: string | null
  seconds: number
  status: string
}

interface Breakdown {
  totals: { unreviewed_stop_seconds: number }
  unreviewed_stops: (Omit<Stop, 'seconds' | 'status'> & { planned_seconds: number })[]
}

export function PeriodStops({ org, source }: { org: string; source: string }) {
  const [search, setSearch] = useSearchParams()
  const { caps } = useSession()
  const unreviewed = search.get('view') === 'unreviewed'
  const machine = unreviewed ? search.get('machine') : null
  const status = search.get('status') ?? DEFAULT_FILTER
  const list = useAsync(async () => {
    if (unreviewed) {
      const board = await api.get<Breakdown>(
        orgUrl(org, `/analytics/dashboard${qs({ source, machine, include_unreviewed: 'true' })}`),
      )
      return {
        seconds: board.totals.unreviewed_stop_seconds,
        rows: board.unreviewed_stops.map((row) => ({
          ...row,
          seconds: row.planned_seconds,
          status: row.end ? 'Не разобрано' : 'Остановка продолжается',
        })),
      }
    }
    const events = await api.get<{ data: EventRow[] }>(orgUrl(org, `/events${qs({ source, status })}`))
    return {
      seconds: null,
      rows: events.data.map((row) => ({
        ...row,
        event_id: caps?.permissions['evidence.read']?.machines.includes(row.machine) ? row.id : null,
        seconds: row.duration_seconds,
        status: reviewTitle(row.review_status),
      })),
    }
  }, [org, source, machine, unreviewed, status, caps])
  useLiveUpdates(org, { queue_source: source }, true, 10000, () => list.reload(true))
  const title = unreviewed ? 'Неразобранные остановки' : 'События'
  return (
    <Shell crumbs={['События']}>
      {unreviewed && (
        <Link className="back" to={`/analytics${qs({ source, machine })}`}>
          К аналитике
        </Link>
      )}
      <div className="page-head">
        <div>
          <h1>{title}</h1>
          <div className="subtitle">
            {machine ?? 'Все доступные станки'} · {caps?.sources.find((s) => s.slug === source)?.title ?? source}
          </div>
        </div>
      </div>
      {!unreviewed && (
        <div className="chips" role="group" aria-label="Фильтр статуса">
          {FILTERS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`chip${status === key ? ' active' : ''}`}
              aria-pressed={status === key}
              onClick={() => setSearch({ source, status: key })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {!list.data || list.error ? (
        <PageState error={list.error} onRetry={() => void list.reload()} />
      ) : !list.data.rows.length ? (
        <Empty title="Событий нет" text="В этой выборке нет остановок." />
      ) : (
        <section className="panel">
          {/* totals.unreviewed_stop_seconds — сумма плановых секунд STOP без причины из Pareto; перерывы вычтены сервером. */}
          {unreviewed && <h2>{minutes(list.data.seconds)} простоя без установленной причины</h2>}
          <div className="summary-scroll">
            <table className="table" aria-label="Остановки за период">
              <thead>
                <tr>
                  <th>Дата и время</th>
                  <th>Смена</th>
                  <th>Станок</th>
                  <th>{unreviewed ? 'Плановый простой' : 'Длительность'}</th>
                  <th>Статус</th>
                  <th>Действие</th>
                </tr>
              </thead>
              <tbody>
                {list.data.rows.map((row) => (
                  <tr key={row.event_id ?? row.shift_id + row.start}>
                    <td>
                      {date(row.start)}
                      <div className="small">
                        {time(row.start)}
                        {row.end && '–' + time(row.end)}
                      </div>
                    </td>
                    <td>{row.shift}</td>
                    <td>{row.machine}</td>
                    <td>{minutes(row.seconds)}</td>
                    <td>{row.status}</td>
                    <td>
                      {row.event_id ? (
                        <Link
                          className="link"
                          to={`/events/${row.event_id}${qs({ source, shift: row.shift_id, status: 'all', from: unreviewed ? 'unreviewed' : 'period', machine, list_status: unreviewed ? null : status })}`}
                        >
                          Открыть остановку
                        </Link>
                      ) : (
                        <Link className="link" to={`/shifts/${row.shift_id}${qs({ source })}`}>
                          Открыть смену
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </Shell>
  )
}
