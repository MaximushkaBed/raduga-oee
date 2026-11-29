import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api, orgUrl, qs } from '../shared/api'
import { date, range } from '../shared/format'
import type { EventRow, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'

const normalize = (s: string) => s.toLowerCase().replace(/тпа/g, 'tpa').replace(/[‐‑–—]/g, '-').trim()

export function ProductionLookup({ org, source, until, alerts, close }: {
  org: string; source: string; until: string | null; alerts: boolean; close: () => void
}) {
  const [query, setQuery] = useState('')
  const { data, error } = useAsync(async () => {
    const [shifts, events] = await Promise.all([
      api.get<{ data: ShiftSummary[] }>(orgUrl(org, '/shifts' + qs({ source, until }))),
      api.get<{ data: EventRow[] }>(orgUrl(org, '/events' + qs({ source, until }))),
    ])
    return { shifts: shifts.data, events: events.data }
  }, [org, source, until])
  const rows = data && [
    ...data.shifts.filter(s => !alerts || s.no_signal_seconds > 0).map(s => ({
      title: [s.external_id, s.machine, s.product].join(' · '),
      info: alerts ? 'Неполные данные · ' + date(s.date) : date(s.date),
      url: '/shifts/' + s.id + qs({ source }),
    })),
    ...data.events.filter(e => !alerts || e.review_status !== 'confirmed').map(e => ({
      title: [e.record_id, e.machine, range(e.start, e.end)].join(' · '),
      info: e.review_status === 'confirmed' ? 'Решение сохранено' : e.review_status === 'needs_clarification' ? 'Нужно уточнить' : 'На проверке',
      url: '/events/' + e.id + qs({ source, shift: e.shift_id, status: 'all' }),
    })),
  ].filter(r => normalize(r.title + ' ' + r.info).includes(normalize(query)))
  return <>
    <div className="lookup-head"><h2>{alerts ? 'Уведомления' : 'Поиск по производству'}</h2><button className="tool-icon" onClick={close} aria-label="Закрыть окно">×</button></div>
    {!alerts && <input className="lookup-input" aria-label="Искать смену, станок или событие" placeholder="Смена, станок или событие" autoFocus value={query} onChange={e => setQuery(e.target.value)} />}
    {error ? <p role="alert">{error.message}</p> : !rows ? <p role="status">Загрузка…</p> : <div className="lookup-results">
      {rows.map(r => <Link key={r.url} to={r.url} onClick={close}><strong>{r.title}</strong><small>{r.info}</small></Link>)}
      {!rows.length && <p>{alerts ? 'Событий для проверки нет.' : 'Совпадений нет.'}</p>}
    </div>}
  </>
}
