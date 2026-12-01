/**
 * Части экрана тура S01: полоса шагов, показатели копии, факты об остановке, итог решения.
 * Данные приходят от страницы `TourPage`; здесь только раскладка.
 */
import { Link } from 'react-router-dom'
import { dateTime, int, minutes, pct, range } from '../../shared/format'
import { incompleteTitle } from '../../shared/incomplete'
import { plural } from '../../shared/plural'
import type { EventDetail } from '../../shared/types'
import { reviewTitle, reviewTone } from '../events/labels'
import { LossesPanel } from '../overview/LossesPanel'
import { stepPath, type TourOverview, type TourSession } from './tour'

/**
 * Полоса шагов. Засчитанные отмечены галочкой; открыть можно любой шаг до текущего включительно —
 * будущие сервер ещё не засчитал.
 */
export function TourStepper({ session, step }: { session: TourSession; step: number }) {
  return (
    <ol className="tour-steps" aria-label="Шаги демонстрации">
      {session.steps.map((title, i) => {
        const n = i + 1
        const done = n <= session.completed_steps
        const mark = <span className={`tour-dot${done ? ' done' : ''}`}>{done ? '✓' : n}</span>
        return (
          <li key={title} className={n === step ? 'current' : undefined} aria-current={n === step ? 'step' : undefined}>
            {n <= session.current_step && n !== step ? (
              <Link to={stepPath(session.id, n)}>
                {mark} {title}
              </Link>
            ) : (
              <span>
                {mark} {title}
              </span>
            )}
          </li>
        )
      })}
    </ol>
  )
}

/** Показатели личной копии S01 — их считает сервер (`app.shifts.metrics.compute`), клиент только форматирует. */
export function TourKpis({ overview }: { overview: TourOverview }) {
  const n = overview.pending_events
  return (
    <>
      <section className="kpis tour-kpis">
        <div className="kpi">
          <span className="kpi-label">Годные</span>
          <b className="kpi-value">{int(overview.good)}</b>
          <span className="kpi-sub">из задания {int(overview.target_good)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Простой</span>
          <b className="kpi-value">{minutes(overview.stop_seconds)}</b>
          <span className="kpi-sub">остановки станка за смену</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">OEE</span>
          <b className="kpi-value">{pct(overview.oee)}</b>
          <span className="kpi-sub">доступность × производительность × качество</span>
        </div>
        <div className={`kpi${n > 0 ? ' kpi-warm' : ''}`}>
          <span className="kpi-label">На проверке</span>
          <b className="kpi-value">{n}</b>
          <span className="kpi-sub">{plural(n, 'остановка ждёт', 'остановки ждут', 'остановок ждут')} мастера</span>
        </div>
      </section>
      {overview.incomplete_reasons.length > 0 && (
        <div className="alert alert-info">
          Данные неполные: {overview.incomplete_reasons.map(incompleteTitle).join('; ')}.
        </div>
      )}
    </>
  )
}

/** Первый шаг S01 сопоставляет производственное задание с нормативной мощностью смены. */
export function TourLosses({ overview }: { overview: TourOverview }) {
  const { shortfall, losses, slowdown_episodes = [] } = overview
  const first = slowdown_episodes[0]
  if (shortfall == null && !losses && !first) return null
  return (
    <section aria-labelledby="tour-losses-title">
      <h2 id="tour-losses-title">Почему смена не выполнила план</h2>
      {/* shortfall = max(target_good − good, 0); задание смены и итог ОТК берутся из ответа учебного API. */}
      {shortfall != null && (
        <p>
          До задания не хватило <strong>{int(shortfall)} шт.</strong>
        </p>
      )}
      {losses && (
        <>
          <p>
            Теоретический максимум показывает, сколько годных изделий можно было бы выпустить за плановое время при
            нормативном цикле, без остановок и брака.
          </p>
          <LossesPanel losses={losses} />
        </>
      )}
      {first && (
        <>
          <h3>Замедление во время работы</h3>
          <p>
            В состоянии RUN станок продолжал выпускать изделия. Число эпизодов замедления за смену —{' '}
            {int(slowdown_episodes.length)}. В первом эпизоде ({range(first.start, first.end)}) средний цикл занял{' '}
            {int(first.avg_duration_s)} с при нормативе {int(first.ideal_cycle_s)} с.
          </p>
        </>
      )}
    </section>
  )
}

/** Шапка остановки: интервал, длительность, статус проверки, станок. */
export function TourEventFacts({ event }: { event: EventDetail }) {
  return (
    <dl className="tour-facts">
      <div>
        <dt>Событие</dt>
        <dd>Остановка</dd>
      </div>
      <div>
        <dt>Интервал</dt>
        <dd>{range(event.start, event.end)}</dd>
      </div>
      <div>
        <dt>Длительность</dt>
        <dd>{minutes(event.duration_seconds)}</dd>
      </div>
      <div>
        <dt>Статус</dt>
        <dd>
          <span className={`status status-${reviewTone(event.review_status)}`}>
            <i /> {reviewTitle(event.review_status)}
          </span>
        </dd>
      </div>
      <div>
        <dt>Оборудование</dt>
        <dd>{event.machine}</dd>
      </div>
    </dl>
  )
}

/** Сохранённое решение: кто, когда, какая причина и версия. */
export function TourDecisionSummary({ event }: { event: EventDetail }) {
  const d = event.decision
  if (!d) return <p className="muted">Решение ещё не сохранено.</p>
  return (
    <p className="decision-current">
      <b>{d.category_title}</b> · {d.author}, {dateTime(d.created_at)} · версия {d.revision}
      {d.comment && <> — «{d.comment}»</>}
    </p>
  )
}
