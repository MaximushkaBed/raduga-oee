/** Расшифровка строки «Не разобрано» с тем же станком, что в аналитике. */
import { Link, useSearchParams } from 'react-router-dom'
import { Shell } from '../../app/Shell'
import { useSession } from '../../app/session'
import { api, orgUrl, qs } from '../../shared/api'
import { date, minutes, time } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import { Empty, PageState } from '../common'

interface Stop {
  shift_id: string
  shift: string
  machine: string
  start: string
  end: string | null
  event_id: string | null
  planned_seconds: number
}

interface Breakdown {
  totals: { unreviewed_stop_seconds: number }
  unreviewed_stops: Stop[]
}

export function PeriodStops({ org, source }: { org: string; source: string }) {
  const [search] = useSearchParams()
  const { caps } = useSession()
  const machine = search.get('machine')
  const list = useAsync(
    () => api.get<Breakdown>(orgUrl(org, `/analytics/dashboard${qs({ source, machine, include_unreviewed: 'true' })}`)),
    [org, source, machine],
  )
  useLiveUpdates(org, { queue_source: source }, true, 10000, () => list.reload(true))
  return (
    <Shell crumbs={['События']}>
      <Link className="back" to={`/analytics${qs({ source, machine })}`}>
        К аналитике
      </Link>
      <div className="page-head">
        <div>
          <h1>Неразобранные остановки</h1>
          <div className="subtitle">
            {machine ?? 'Все доступные станки'} · {caps?.sources.find((s) => s.slug === source)?.title ?? source}
          </div>
        </div>
      </div>
      {!list.data || list.error ? (
        <PageState error={list.error} onRetry={() => void list.reload()} />
      ) : !list.data.unreviewed_stops.length ? (
        <Empty title="Событий нет" text="В этой выборке нет остановок." />
      ) : (
        <section className="panel">
          {/* totals.unreviewed_stop_seconds — сумма плановых секунд STOP без причины из Pareto; перерывы вычтены сервером. */}
          <h2>{minutes(list.data.totals.unreviewed_stop_seconds)} простоя без установленной причины</h2>
          <div className="summary-scroll">
            <table className="table" aria-label="Остановки за период">
              <thead>
                <tr>
                  <th>Дата и время</th>
                  <th>Смена</th>
                  <th>Станок</th>
                  <th>Плановый простой</th>
                  <th>Статус</th>
                  <th>Действие</th>
                </tr>
              </thead>
              <tbody>
                {list.data.unreviewed_stops.map((row) => (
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
                    <td>{minutes(row.planned_seconds)}</td>
                    <td>{row.end ? 'Не разобрано' : 'Остановка продолжается'}</td>
                    <td>
                      {row.event_id ? (
                        <Link
                          className="link"
                          to={`/events/${row.event_id}${qs({ source, shift: row.shift_id, status: 'all', from: 'unreviewed', machine })}`}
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
