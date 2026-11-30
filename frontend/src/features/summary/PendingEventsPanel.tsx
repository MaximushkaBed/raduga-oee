/** Строка «Остановки на проверке» экрана 16: сколько остановок дня ждут решения мастера и вход в очередь. */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import { plural } from '../../shared/plural'
import type { Summary } from './types'

/**
 * Очередь открывается сразу по всем доступным сменам дня (`filters` из сводки → `/events?date=`), чтобы
 * руководитель видел все неразобранные остановки дня, а не одной смены. Если сервер даты не прислал —
 * первая смена с неразобранными остановками. Без права решать очередь открывается для просмотра.
 */
export function PendingEventsPanel({
  pending,
  source,
  canDecide,
}: {
  pending: Summary['pending_events']
  source: string
  canDecide: boolean
}) {
  const n = pending.count
  const to = pending.filters
    ? `/events${qs({ ...pending.filters })}`
    : pending.first_shift_id
      ? `/events${qs({ source, shift: pending.first_shift_id, status: 'pending' })}`
      : null
  return (
    <div className="summary-queue">
      {n === 0 ? (
        <span className="status status-ok">
          <i /> Остановок на проверке нет
        </span>
      ) : (
        <>
          <span className="status status-pending">
            <i />{' '}
            <b>
              {n} {plural(n, 'остановка', 'остановки', 'остановок')} на проверке
            </b>
          </span>
          {to && (
            <Link className="link" to={to}>
              Открыть очередь <IconArrow />
            </Link>
          )}
          {!canDecide && <span className="muted small">Причины подтверждает мастер</span>}
        </>
      )}
    </div>
  )
}
