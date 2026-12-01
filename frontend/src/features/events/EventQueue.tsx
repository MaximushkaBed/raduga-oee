/**
 * Очередь остановок слева на экране 03: фильтр статуса и список строк. Ссылки на строки сохраняют
 * источник, область (смену или день, `scope.ts`) и фильтр из адреса, чтобы переход между событиями их
 * не терял. В очереди дня у строки подписаны станок и смена — остановки в ней из разных смен.
 */
import { Link } from 'react-router-dom'
import { qs, type ApiError } from '../../shared/api'
import { minutes, range } from '../../shared/format'
import { IconSpark } from '../../shared/icons'
import type { EventRow } from '../../shared/types'
import { ErrorBox } from '../common'
import { FILTERS, queueCategorySuffix, queueSubtitle, reviewTitle, reviewTone } from './labels'

/** Список остановок с фильтром; выбранная строка подсвечена. */
export function EventQueue({
  status,
  onFilter,
  rows,
  error,
  source,
  scope,
  showShift = false,
  eventId,
}: {
  status: string
  onFilter: (status: string) => void
  /** `null` — очередь ещё грузится */
  rows: EventRow[] | null
  error: ApiError | null
  source: string
  /** `{ shift }` или `{ date }` для ссылок строк */
  scope: { shift?: string; date?: string }
  /** очередь дня: подписывать станок и смену строки */
  showShift?: boolean
  eventId: string | undefined
}) {
  return (
    <section className="queue" aria-label="Очередь остановок">
      <h2 className="queue-title">Остановки{showShift ? ' дня' : ' смены'}</h2>
      <div className="chips" role="group" aria-label="Фильтр статуса">
        {FILTERS.map(([k, label]) => (
          <button
            type="button"
            key={k}
            className={`chip${status === k ? ' active' : ''}`}
            onClick={() => onFilter(k)}
            aria-pressed={status === k}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <ErrorBox error={error} />}
      {rows && rows.length === 0 && <p className="muted small">Нет событий с этим статусом.</p>}
      <ul>
        {rows?.map((q) => (
          <li key={q.id}>
            <Link
              to={`/events/${q.id}${qs({ source, ...scope, status })}`}
              className={`queue-item review-${reviewTone(q.review_status)}${q.id === eventId ? ' active' : ''}`}
            >
              <IconSpark width={18} height={18} className="muted" />
              <span className="qi-body">
                {/* в очереди дня станок и смена — отдельной строкой: в одной строке с временем она переносилась */}
                {showShift && (
                  <span className="qi-where">
                    {q.machine} · {q.shift}
                  </span>
                )}
                <b>
                  {range(q.start, q.end)} · {minutes(q.duration_seconds)}
                  {queueCategorySuffix(q)}
                </b>
                <span className="muted small">{queueSubtitle(q)}</span>
                {!!q.active_proposal_count && (
                  <span className="muted small">Предложения сотрудников: {q.active_proposal_count}</span>
                )}
              </span>
              {/* статус словами, а не только цветом кружка — как плашка итога в списке смен */}
              <span className={`review-pill review-${reviewTone(q.review_status)}`}>
                {reviewTitle(q.review_status)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
