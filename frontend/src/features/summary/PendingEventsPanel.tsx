/** Панель «События на проверке» экрана 16: сколько остановок дня ждут решения мастера и ссылка на очередь. */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import { plural } from './plural'
import type { Summary } from './types'

/** Очередь открывается на первой смене с неразобранными остановками; источник передаётся дальше. */
export function PendingEventsPanel({ pending, source }: { pending: Summary['pending_events']; source: string }) {
  return (
    <section className="panel">
      <h2>События на проверке</h2>
      <div className="pending-row">
        <span className={`status ${pending.count ? 'status-pending' : 'status-ok'}`}>
          <i /> {pending.count} {plural(pending.count, 'остановка', 'остановки', 'остановок')}
        </span>
        {pending.first_shift_id ? (
          <Link className="link" to={`/events${qs({ source, shift: pending.first_shift_id, status: 'pending' })}`}>
            Открыть очередь <IconArrow />
          </Link>
        ) : (
          <span className="muted">все остановки дня разобраны</span>
        )}
      </div>
    </section>
  )
}
