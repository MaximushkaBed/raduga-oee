/**
 * Экран 15 «Учебные разборы» — `/demo/sessions/:sessionId/steps/:step`.
 *
 * Данные: `GET /demo/sessions/{id}` (прогресс), `…/workspace/shifts/{shift}/analysis` (показатели копии),
 * `…/workspace/events/{event}` (свидетельства выбранной остановки). Всё — в личной копии учебных
 * данных: рабочая организация не меняется (docs/architecture/demo-s01.md).
 *
 * Правила: шаг засчитывает сервер. «Далее» на текущем шаге — `POST …/steps/{n}/complete`, на уже
 * пройденном — просто переход. На шаге 3 сервер проверяет версию решения S01 или область ОТК в S10. «Выйти из демо» сохраняет прогресс до конца срока копии.
 */
import { useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, errorText } from '../shared/api'
import { minutes, pct } from '../shared/format'
import { IconBack } from '../shared/icons'
import { plural } from '../shared/plural'
import type { EventDetail } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { EvidenceList } from './events/EvidenceList'
import { ForecastExampleStep, type ForecastExample } from './tour/ForecastExampleStep'
import { IncompleteShiftStep } from './tour/IncompleteShiftStep'
import { TourDecision } from './tour/TourDecision'
import { LocalCauseHint } from './events/LocalCauseHint'
import { CycleModesPanel } from './overview/CycleModesPanel'
import { TourDecisionSummary, TourEventFacts, TourKpis, TourLosses, TourStepper } from './tour/TourParts'
import {
  type QualityScope,
  DECISION_STEP,
  TOURS,
  startTour,
  stepPath,
  tourUrl,
  visibleStep,
  type ReturnContext,
  type TourOverview,
  type TourSession,
} from './tour/tour'

const CRUMBS = [
  <Link key="help" to="/help">
    Помощь
  </Link>,
  'Демонстрация',
]

export function TourPage() {
  const { sessionId = '', step: rawStep } = useParams()
  const session = useAsync(() => api.get<TourSession>(tourUrl(sessionId)), [sessionId])
  const s = session.data

  if (!s || s.id !== sessionId || session.error)
    return (
      <Shell crumbs={CRUMBS}>
        {session.error?.status === 404 ? (
          <Empty
            title="Учебная сессия не найдена"
            text={
              <>
                Копия живёт сутки, и её могли заменить новой. <Link to="/help">Начните демонстрацию заново</Link>.
              </>
            }
          />
        ) : (
          <PageState error={session.error} onRetry={() => void session.reload()} />
        )}
      </Shell>
    )

  const step = visibleStep(rawStep, s)
  if (step === null) return <Navigate to={stepPath(s.id, s.current_step)} replace />
  return <TourScreen key={s.id} session={s} step={step} onSession={session.setData} reloadSession={session.reload} />
}

function TourScreen({
  session: s,
  step,
  onSession,
  reloadSession,
}: {
  session: TourSession
  step: number
  onSession: (s: TourSession) => void
  reloadSession: (silent?: boolean) => Promise<void>
}) {
  const navigate = useNavigate()
  const { org, switchOrg } = useSession()
  // У архива прогноза отдельные снимки для каждого шага. При возврате к отсечке заново читаем
  // разрешённый снимок, чтобы факт целевой смены не просочился из предыдущего ответа.
  const exampleStep = s.tour === 'days21' ? step : null
  const work = useAsync(async () => {
    if (exampleStep !== null) {
      const example = await api.get<ForecastExample>(tourUrl(s.id, `/forecast-example?step=${exampleStep}`))
      return { example }
    }
    if (!s.shift_id || !s.event_id) throw new Error('Учебная смена недоступна.')
    const [overview, event] = await Promise.all([
      api.get<TourOverview>(tourUrl(s.id, `/workspace/shifts/${encodeURIComponent(s.shift_id)}/analysis`)),
      api.get<EventDetail>(tourUrl(s.id, `/workspace/events/${encodeURIComponent(s.event_id)}`)),
    ])
    return { overview, event }
  }, [s.id, s.shift_id, s.event_id, s.completed_steps, exampleStep])
  const [scope, setScope] = useState<QualityScope | null>(null)
  const scenario = TOURS[s.tour]
  const guide = scenario.guide[step]
  const stepCount = s.steps.length
  const decisionStep = s.tour === 's01' && step === DECISION_STEP
  const [busy, setBusy] = useState(false)
  const [actionError, setActionError] = useState('')

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setActionError('')
    try {
      await action()
    } catch (e) {
      setActionError(errorText(e, fallback))
    } finally {
      setBusy(false)
    }
  }

  const event = work.data?.event
  const overview = work.data?.overview
  const example = work.data?.example?.step === step ? work.data.example : null
  const isCurrent = step === s.current_step && !s.completed
  // Шаг решения засчитывается с версией решения из карточки D0. Прогресс и карточка перечитываются
  // параллельно, и «можно завершить» может прийти раньше самой карточки с решением — тогда ждём её.
  const submission = guide.submission?.({ revision: event?.decision?.revision ?? null, scope })
  const materialReady =
    !work.error &&
    (s.tour === 'days21'
      ? !!example &&
        (step < 2 || example.history.length > 0) &&
        (step < 3 || !!example.forecast) &&
        (step < 4 || !!example.evaluation)
      : !!event && !!overview && (s.tour !== 's10' || step !== 2 || !!overview.signal_gap))
  const canAdvance = materialReady && (!isCurrent || (s.can_complete_step && submission !== null))

  const next = () =>
    run(async () => {
      if (isCurrent) {
        const r = await api.post<TourSession>(tourUrl(s.id, `/steps/${step}/complete`), submission ?? undefined)
        onSession(r)
      }
      if (step < stepCount) navigate(stepPath(s.id, step + 1))
    }, 'Не удалось перейти к следующему шагу.')

  const exit = () =>
    run(async () => {
      const ctx = await api.post<ReturnContext>(tourUrl(s.id, '/exit'))
      if (ctx.screen === 'shift' && ctx.organization && ctx.shift_id) {
        if (ctx.organization !== org) await switchOrg(ctx.organization)
        navigate(`/shifts/${encodeURIComponent(ctx.shift_id)}`)
      } else navigate(ctx.screen === 'help' ? '/help' : '/')
    }, 'Не удалось выйти из демонстрации.')

  const restart = () =>
    run(async () => {
      const fresh = await startTour(org, s.tour, s.id)
      navigate(stepPath(fresh.id, fresh.current_step))
    }, 'Не удалось начать заново.')

  const onDecisionSaved = async () => {
    await Promise.all([work.reload(true), reloadSession(true)])
  }

  return (
    <Shell crumbs={[...CRUMBS, scenario.title]}>
      <div className="tour-banner">
        <span className="tour-play" aria-hidden="true">
          ▶
        </span>
        <b>Демонстрация · {scenario.title}</b>
        <span className="tour-copy">{s.tour === 'days21' ? 'Подготовленный прогон' : 'Учебная копия'}</span>
        <button type="button" className="link" onClick={() => void exit()} disabled={busy}>
          Выйти из демо
        </button>
      </div>
      <TourStepper session={s} step={step} />
      <div className="tour-layout">
        <div className="tour-main">
          {example && !work.error ? (
            <ForecastExampleStep example={example} />
          ) : overview && event && !work.error ? (
            s.tour === 's10' ? (
              <IncompleteShiftStep
                step={step}
                overview={overview}
                event={event}
                completed={s.completed}
                scope={scope}
                onScope={(value) => {
                  setScope(value)
                  setActionError('')
                }}
              />
            ) : (
              <StepBody step={step} sessionId={s.id} overview={overview} event={event} onSaved={onDecisionSaved} />
            )
          ) : (
            <PageState error={work.error} onRetry={() => void work.reload()} />
          )}
        </div>
        <aside className="tour-side" aria-label="Подсказка шага">
          <span className="tour-badge">
            Шаг {step} из {stepCount}
          </span>
          <h2>{guide.title}</h2>
          <p>{guide.text}</p>
          {decisionStep && overview && !event?.decision && <Forecast overview={overview} />}
          {actionError && (
            <div className="alert alert-error" role="alert">
              {actionError}
            </div>
          )}
          {s.completed && step === stepCount ? (
            <>
              <div className="alert alert-ok" role="status">
                Демонстрация пройдена.
              </div>
              <button type="button" className="btn btn-primary" onClick={() => void exit()} disabled={busy}>
                Выйти из демо
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void restart()} disabled={busy}>
                Пройти заново
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void next()}
                disabled={busy || !canAdvance}
              >
                {guide.next}
              </button>
              {!canAdvance && decisionStep && !event?.decision && (
                <p className="muted small">Сначала сохраните решение.</p>
              )}
            </>
          )}
          {step > 1 && (
            <Link to={stepPath(s.id, step - 1)} className="btn btn-ghost">
              <IconBack /> Назад
            </Link>
          )}
          <p className="muted small">
            {s.tour === 'days21'
              ? 'Шаги сохраняются в вашей учебной сессии.'
              : 'Изменения сохраняются только в учебной копии.'}
          </p>
        </aside>
      </div>
    </Shell>
  )
}

/** Чего ждать после решения: очередь короче на одну остановку, простой и OEE — те же (их не меняет причина). */
function Forecast({ overview }: { overview: TourOverview }) {
  const left = Math.max(overview.pending_events - 1, 0)
  return (
    <div className="alert alert-info">
      После сохранения на проверке останется {left} {plural(left, 'остановка', 'остановки', 'остановок')}. Общий простой
      — {minutes(overview.stop_seconds)}, OEE — {pct(overview.oee)}.
    </div>
  )
}

function StepBody({
  step,
  sessionId,
  overview,
  event,
  onSaved,
}: {
  step: number
  sessionId: string
  overview: TourOverview
  event: EventDetail
  onSaved: () => Promise<void>
}) {
  if (step === 1)
    return (
      <>
        <h1>Обзор смены S01</h1>
        <p className="subtitle">Станок {overview.machine} · учебная копия</p>
        <TourKpis overview={overview} />
        <TourLosses overview={overview} />
        <CycleModesPanel modes={overview.cycle_modes} />
      </>
    )
  if (step === 4)
    return (
      <>
        <h1>Результат</h1>
        <TourKpis overview={overview} />
        <section className="decision">
          <h3>Сохранённое решение</h3>
          <TourDecisionSummary event={event} />
          <p className="muted">
            Длительность остановки — {minutes(event.duration_seconds)}, как и до решения: причина меняет только разбивку
            простоя по категориям.
          </p>
        </section>
      </>
    )
  return (
    <>
      <h1>Разбор события</h1>
      <TourEventFacts event={event} />
      <EvidenceList evidence={event.evidence} canReadRaw={false} onOpenRaw={() => undefined} />
      <LocalCauseHint hint={event.local_cause_hint} />
      {step === DECISION_STEP && <TourDecision sessionId={sessionId} event={event} onSaved={onSaved} />}
    </>
  )
}
