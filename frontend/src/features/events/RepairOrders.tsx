/** Поручения одной остановки. Набор действий определяется сервером для каждой версии решения. */
import { useRef, useState } from 'react'
import { api, orgUrl } from '../../shared/api'
import { dateTime, minutes } from '../../shared/format'
import type { EventDetail, RepairOrder } from '../../shared/types'

export function RepairSummary({ order }: { order: RepairOrder }) {
  return (
    <>
      <strong>
        {['', 'Ожидает наладчика', 'В работе', 'Ремонт закрыт'][order.version]} · решение №{order.decision_revision}
      </strong>
      <p>
        Назначил {order.assigned_by} · {dateTime(order.assigned_at)}
      </p>
      {order.accepted_at && (
        <p>
          Принял {order.assignee} · {dateTime(order.accepted_at)}
        </p>
      )}
      {order.closed_at && (
        <p>
          Закрыто {dateTime(order.closed_at)} · время ремонта{' '}
          {order.repair_seconds !== null && order.repair_seconds < 60 ? 'меньше минуты' : minutes(order.repair_seconds)}
          <br />
          {order.result}
        </p>
      )}
    </>
  )
}

function RepairAction({
  org,
  eventId,
  revision,
  version,
  refresh,
}: {
  org: string
  eventId: string
  revision: number
  version: 0 | 1 | 2
  refresh: () => Promise<void>
}) {
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<{ signature: string; key: string } | null>(null)
  const label = ['Передать ремонтной службе', 'Принять в работу', 'Закрыть ремонт'][version]
  async function submit() {
    setBusy(true)
    setError('')
    const body = {
      action: ['assign', 'accept', 'close'][version],
      expected_version: version,
      result: version === 2 ? result.trim() : null,
    }
    const signature = JSON.stringify(body)
    try {
      if (request.current?.signature !== signature) request.current = { signature, key: crypto.randomUUID() }
      await api.put(orgUrl(org, `/events/${eventId}/repairs/${revision}`), body, {
        'Idempotency-Key': request.current.key,
      })
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось сохранить переход.')
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      {version === 2 && (
        <label>
          Результат ремонта
          <textarea required maxLength={1000} value={result} onChange={(e) => setResult(e.target.value)} />
        </label>
      )}
      <button type="submit" className="btn" disabled={busy || (version === 2 && !result.trim())}>
        {label}
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

export function RepairOrders({
  event,
  org,
  refresh,
}: {
  event: EventDetail
  org: string
  refresh: () => Promise<void>
}) {
  if (!event.can_assign_repair && !event.repairs?.length) return null
  const shared = { org, eventId: event.id, refresh }
  return (
    <section className="panel" aria-label="Ремонтная служба">
      <h2>Ремонтная служба</h2>
      {event.can_assign_repair && <RepairAction key={event.version} {...shared} revision={event.version} version={0} />}
      {event.repairs?.map((order) => (
        <article key={order.decision_revision}>
          <RepairSummary order={order} />
          {(order.can_accept || order.can_close) && (
            <RepairAction
              key={order.version}
              {...shared}
              revision={order.decision_revision}
              version={order.can_accept ? 1 : 2}
            />
          )}
        </article>
      ))}
    </section>
  )
}
