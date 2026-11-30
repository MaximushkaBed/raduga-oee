/** Сменный факт для сверки. Длительности и статус готовности берём из расчёта backend, включая пересмотр. */
import { Link } from 'react-router-dom'
import { CATEGORY_TITLES, date, dateTime, int, minutes } from '../../shared/format'
import type { AccountingSummary, Analysis } from '../../shared/types'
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
  const observed = metrics.complete ? '' : ' по учтённой части'
  const seconds = accounting?.downtime_by_category_seconds
  const unresolved = analysis.events.find((event) => event.review_status !== 'confirmed')
  return (
    <section className="panel accounting-panel" aria-labelledby="accounting-heading">
      <div className="panel-head">
        <h2 id="accounting-heading">Итог для учёта</h2>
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
              .filter(([key]) => seconds[key] > 0)
              .map(([key, title]) => (
                <div key={key}>
                  <dt>{title}</dt>
                  <dd>{minutes(seconds[key])}</dd>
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
        </>
      ) : (
        <p className="muted">Сведения о готовности смены недоступны.</p>
      )}
    </section>
  )
}
