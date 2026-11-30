/** История по сигналу контроллера загружается только при открытии раздела мастером. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { dateTime } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import { PageState } from '../common'

interface Props {
  org: string
  eventId: string
  source: string
}

interface SimilarStop {
  event_id: string
  shift_id: string
  shift: string
  start: string
  matched_message: string
  category_title: string
  revision: number
  comment: string | null
}

export function SimilarStops(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <details className="history" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Похожие подтверждённые остановки</summary>
      {open && <History {...props} />}
    </details>
  )
}

function History({ org, eventId, source }: Props) {
  const result = useAsync(
    () => api.get<SimilarStop[]>(orgUrl(org, `/events/${encodeURIComponent(eventId)}/similar`)),
    [org, eventId],
  )
  useLiveUpdates(org, { queue_source: source }, true, 10000, () => result.reload(true))
  if (result.error || !result.data) return <PageState error={result.error} onRetry={() => void result.reload()} />
  if (!result.data.length)
    return <p>В этом источнике у станка нет более ранних подтверждённых остановок с таким же сообщением.</p>
  return (
    <ul>
      {result.data.map((item) => (
        <li key={item.event_id}>
          <Link
            to={`/events/${encodeURIComponent(item.event_id)}${qs({ source, shift: item.shift_id, status: 'all' })}`}
          >
            Смена {item.shift} · {dateTime(item.start)}
          </Link>
          <p>Сообщение контроллера · {item.matched_message}</p>
          <p>
            Решение мастера · {item.category_title} · версия {item.revision}
          </p>
          {item.comment && <p>{item.comment}</p>}
        </li>
      ))}
    </ul>
  )
}
