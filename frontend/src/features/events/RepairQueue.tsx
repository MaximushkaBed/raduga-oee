/** Рабочая очередь наладчика по всем доступным станкам текущего источника. */
import { Link } from 'react-router-dom'
import { Shell } from '../../app/Shell'
import { api, orgUrl, qs } from '../../shared/api'
import { range } from '../../shared/format'
import type { EventRow } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import { Empty, PageState } from '../common'

export function RepairQueue({ org, source }: { org: string; source: string }) {
  const queue = useAsync(
    () => api.get<{ data: EventRow[] }>(orgUrl(org, `/events${qs({ source, status: 'repair' })}`)),
    [org, source],
  )
  useLiveUpdates(org, { queue_source: source }, true, 10000, () => queue.reload(true))
  return (
    <Shell crumbs={['События', 'Поручения']}>
      <h1>Поручения ремонтной службе</h1>
      <Link to={`/events${qs({ source, status: 'all' })}`}>Все остановки</Link>
      {queue.error || !queue.data ? (
        <PageState error={queue.error} onRetry={() => void queue.reload()} />
      ) : queue.data.data.length ? (
        <ul>
          {queue.data.data.map((event) => (
            <li key={event.id}>
              <Link to={`/events/${event.id}${qs({ source, shift: event.shift_id, status: 'all' })}`}>
                {event.machine} · {event.shift} · {range(event.start, event.end)}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <Empty title="Открытых поручений нет" text="Здесь появятся остановки, которые мастер передаст в ремонт." />
      )}
    </Shell>
  )
}
