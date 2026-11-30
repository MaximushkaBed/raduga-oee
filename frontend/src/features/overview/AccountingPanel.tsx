/** Сменный факт для сверки. Длительности и статус готовности берём из расчёта backend, включая пересмотр. */
import { useEffect, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { CATEGORY_TITLES, date, dateTime, int, minutes, range } from '../../shared/format'
import type { AccountingSummary, Analysis } from '../../shared/types'
import { AccountingDownload } from './AccountingDownload'
import { PlanOptions } from './PlanOptions'
import { eventUrl } from './shiftView'

const READINESS: Record<AccountingSummary['readiness'], string> = {
  open: 'Смена идёт',
  incomplete: 'Неполные данные',
  needs_review: 'Требуется разбор',
  ready: 'Готово к передаче',
}

/** Данные ОТК при неполном покрытии подписаны как наблюдаемые. Готовность не подтверждает приём в 1С. */
export function AccountingPanel({ analysis }: { analysis: Analysis }) {
  const { accounting, context, metrics } = analysis
  const heading = useRef<HTMLHeadingElement>(null)
  const { hash } = useLocation()
  // При переходе со станка якорь появляется только после загрузки смены по API.
  useEffect(() => {
    if (hash === '#accounting-heading') heading.current?.scrollIntoView()
  }, [hash, context.shift_id])
  const observed = metrics.complete ? '' : ' по учтённой части'
  const seconds = accounting?.downtime_by_category_seconds
  const unresolved = analysis.events.find((event) => event.review_status !== 'confirmed')
  const entries = analysis.events.filter((event) => event.review_status === 'confirmed' && event.decision?.comment)
  return (
    <section className="panel accounting-panel" aria-labelledby="accounting-heading">
      <div className="panel-head">
        <h2 id="accounting-heading" ref={heading}>
          Итог для учёта
        </h2>
        {accounting && (
          <span className={`tone-pill ${accounting.readiness === 'ready' ? 'ok' : 'below'}`}>
            {READINESS[accounting.readiness]}
          </span>
        )}
      </div>
      <p className="muted">
        {date(context.date)} · {context.machine} · смена {context.shift} · {context.product} · {context.source_title}
      </p>
      {accounting && seconds ? (
        <>
          {/* Задание из shifts.target_good, годные и брак из quality_summaries; null остаётся неизвестным. */}
          <dl className="accounting-facts">
            <div>
              <dt>Задание</dt>
              <dd>{int(metrics.target_good)} шт</dd>
            </div>
            <div>
              <dt>Годные{observed}</dt>
              <dd>{int(metrics.good)} шт</dd>
            </div>
            <div>
              <dt>Брак{observed}</dt>
              <dd>{int(metrics.rejected)} шт</dd>
            </div>
          </dl>
          <h3>Простой по причинам</h3>
          {/* accounting распределяет плановое время STOP из state_observations по актуальным решениям мастера. */}
          <dl className="accounting-reasons">
            {Object.entries(CATEGORY_TITLES)
              .filter(([key]) => seconds[key] > 0 || (accounting.confirmed_counts?.[key] ?? 0) > 0)
              .map(([key, title]) => (
                <div key={key}>
                  <dt>{title}</dt>
                  <dd>
                    {minutes(seconds[key])}
                    {accounting.confirmed_counts && ` · случаев: ${accounting.confirmed_counts[key] ?? 0}`}
                  </dd>
                </div>
              ))}
            <div>
              <dt>На проверке</dt>
              <dd>{minutes(seconds.pending)}</dd>
            </div>
            <div>
              <dt>Всего простоя{observed}</dt>
              <dd>{minutes(seconds.total)}</dd>
            </div>
            {metrics.no_signal_seconds > 0 && (
              <div>
                <dt>Без связи</dt>
                <dd>{minutes(metrics.no_signal_seconds)}</dd>
              </div>
            )}
          </dl>
          {entries.length > 0 && (
            <details className="history">
              <summary>Записи мастера за смену ({entries.length})</summary>
              <ul>
                {entries.map((event) => (
                  <li key={event.id}>
                    <Link to={eventUrl(event.id, context.source, context.shift_id)}>
                      {range(event.start, event.end)} · {event.decision?.category_title}
                    </Link>
                    {' — '}
                    {event.decision?.comment} · {event.decision?.author}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {unresolved && accounting.pending_events > 0 && (
            <Link className="link" to={eventUrl(unresolved.id, context.source, context.shift_id)}>
              Разобрать остановки смены ({accounting.pending_events})
            </Link>
          )}
          {accounting.exchange_status === 'accepted' && accounting.receipt ? (
            <p className="footnote">
              Принято в 1С · {accounting.receipt.reference} · {dateTime(accounting.receipt.accepted_at)}
            </p>
          ) : (
            <p className="footnote">Обмен с 1С не подключён</p>
          )}
          <PlanOptions key={context.shift_id} analysis={analysis} />
          <AccountingDownload key={`export-${context.shift_id}`} context={context} />
        </>
      ) : (
        <p className="muted">Сведения о готовности смены недоступны.</p>
      )}
    </section>
  )
}
