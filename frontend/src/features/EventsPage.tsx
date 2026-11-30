/**
 * Экран 03 «События и остановка» — `/events/:eventId?source=…&(shift=…|date=…)&status=…`.
 * ИИ только предлагает категорию, решает мастер; без права `decide` блок решения не показывается,
 * а сервер всё равно проверяет каждое действие (ADR-0007). Фильтр, смена и источник живут в адресе.
 * Пока идёт анализ, ждём `assessment.finished` по SSE; без потока — опрос раз в 1,5 с.
 * Части экрана — в `events/`.
 */
import { useEffect, useRef } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date as fmtDate, minutes, pct } from '../shared/format'
import { IconBack } from '../shared/icons'
import type { Analysis, EventDetail, EventRow, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { useLiveUpdates } from '../shared/useLiveUpdates'
import { Empty, ErrorBox, Loading, PageState } from './common'
import { EventDetailView } from './events/EventDetailView'
import { EventQueue } from './events/EventQueue'
import { HowTo } from './events/HowTo'
import { DEFAULT_FILTER } from './events/labels'
import { queueScope, scopeParams } from './events/scope'

/** Запасной опрос события, пока идёт анализ ИИ: мастер ждёт ответа на экране, поэтому интервал короткий. */
const ASSESSMENT_POLL_MS = 1500

/** «Назад»: из очереди дня — в сводку этого дня, из очереди смены — в обзор смены. */
function backUrl(day: string | null, shiftId: string | null, source: string): string {
  if (day) return `/overview${qs({ source, date: day })}`
  if (shiftId) return `/shifts/${shiftId}${qs({ source })}`
  return '/overview'
}

/**
 * Очередь области (`shift` или `date`) с фильтром `status`; если она пуста — та же область со всеми
 * статусами, чтобы `/events` открыл событие, а не пустой экран.
 */
async function queueOrAll(org: string, scope: Record<string, string | null>, status: string): Promise<EventRow[]> {
  const load = (s: string) => api.get<{ data: EventRow[] }>(orgUrl(org, `/events${qs({ ...scope, status: s })}`))
  const ev = await load(status)
  return ev.data.length ? ev.data : (await load('all')).data
}

/**
 * `/events` без выбранного события: перенаправляет на первое событие очереди. Смена — из `?shift=`,
 * иначе первая смена источника с остановками на проверке (иначе просто первая). Если с текущим
 * фильтром очередь пуста, открывается первое событие смены с любым статусом, а не пустой экран.
 */
export function EventsIndex() {
  const { org } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  const shiftParam = search.get('shift')
  const day = search.get('date')
  const status = search.get('status') ?? DEFAULT_FILTER
  const { data, error } = useAsync(async () => {
    // очередь за день (из сводки руководителя): все доступные смены дня, смена не нужна
    if (day) return { shift: null, events: await queueOrAll(org!, { source, date: day }, status) }
    let shift = shiftParam
    if (!shift) {
      const shifts = await api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source })}`))
      shift = (shifts.data.find((s) => s.pending_events > 0) ?? shifts.data[0])?.id ?? null
    }
    if (!shift) return { shift: null, events: [] as EventRow[] }
    return { shift, events: await queueOrAll(org!, { source, shift }, status) }
  }, [org, source, shiftParam, day, status])
  if (error || !data)
    return (
      <Shell crumbs={['События']}>
        <PageState error={error} />
      </Shell>
    )
  if (!data.events.length)
    return (
      <Shell crumbs={['События']}>
        <Empty
          title="Событий нет"
          text={day ? 'В выбранный день нет остановок.' : 'В выбранной смене нет остановок.'}
        />
      </Shell>
    )
  const scope = day ? { date: day } : { shift: data.shift }
  return <Navigate to={`/events/${data.events[0].id}${qs({ source, ...scope, status })}`} replace />
}

/** Очередь остановок смены слева и разбор выбранной справа. */
/** «. На проверке 2 из 2» — сколько остановок смены ещё ждут решения мастера. */
function pendingText(events: EventRow[] | undefined): string {
  if (!events?.length) return ''
  const waiting = events.filter((e) => e.review_status !== 'confirmed').length
  return waiting === 0 ? '. Все остановки разобраны' : `. На проверке ${waiting} из ${events.length}`
}

export function EventsPage() {
  const { eventId } = useParams()
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const status = search.get('status') ?? DEFAULT_FILTER

  const detail = useAsync(() => api.get<EventDetail>(orgUrl(org!, `/events/${eventId}`)), [org, eventId])
  // область очереди: день (из сводки) или смена из адреса, а при прямой ссылке — смена самого события
  const scope = queueScope(search, detail.data?.shift_id ?? null)
  const scopeQs = scopeParams(scope)
  const scopeKey = JSON.stringify(scopeQs)
  // смена для шапки и ссылок «к обзору» — всегда смена открытого события
  const shiftId = scope.kind === 'shift' ? scope.shift : (detail.data?.shift_id ?? null)
  const queue = useAsync(
    () =>
      scope.kind !== 'none'
        ? api.get<{ data: EventRow[] }>(orgUrl(org!, `/events${qs({ source, ...scopeQs, status })}`))
        : Promise.resolve({ data: [] }),
    // область сравниваем по значению (scopeKey): объект scopeQs новый на каждом рендере
    [org, source, scopeKey, status],
  )
  const shift = useAsync(
    () => (shiftId ? api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)) : Promise.resolve(null)),
    [org, shiftId],
  )

  // Пока анализ выполняется — ждём уведомление `assessment.finished` по SSE (без потока — опрос, ADR-0014).
  const running = detail.data?.assessment?.status === 'running'
  useLiveUpdates(org, { event_id: eventId! }, running, ASSESSMENT_POLL_MS, () => detail.reload(true))
  // Когда анализ закончился, обновляем очередь и шапку: в них тоже видна предложенная категория.
  // В зависимостях — reload-функции: они меняются только с областью запроса, а объекты useAsync — каждый рендер.
  const wasRunning = useRef(false)
  const reloadQueue = queue.reload
  const reloadShift = shift.reload
  useEffect(() => {
    if (wasRunning.current && !running) {
      void reloadQueue(true)
      void reloadShift(true)
    }
    wasRunning.current = running
  }, [running, reloadQueue, reloadShift])

  const refreshAll = async () => {
    await Promise.all([detail.reload(true), queue.reload(true), shift.reload(true)])
  }

  useLiveUpdates(
    org,
    { queue_source: source, queue_shift: scopeQs.shift, queue_date: scopeQs.date },
    Boolean(detail.data && scope.kind !== 'none'),
    10000,
    refreshAll,
  )

  const setFilter = (s: string) => {
    const next = new URLSearchParams(search)
    next.set('status', s)
    setSearch(next, { replace: true })
  }

  const e = detail.data
  const isDay = scope.kind === 'day'
  const back = backUrl(isDay ? scope.date : null, shiftId, source)
  const crumbs = [
    <Link key="s" to={back}>
      {isDay ? `Сводка за ${fmtDate(scope.date)}` : `Смена ${e?.shift ?? ''}`}
    </Link>,
    'События',
  ]
  const mt = shift.data?.metrics

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to={back}>
        <IconBack /> {isDay ? 'К сводке дня' : 'К обзору смены'}
      </Link>
      <div className="page-head">
        <div>
          {/* экран называется по действию: «разбор» — мастер подтверждает причины, а не просто смотрит события */}
          <h1>
            {isDay
              ? `Разбор остановок за ${fmtDate(scope.date)}`
              : `Разбор остановок · смена ${e?.shift ?? ''} · ${e?.machine ?? ''}`}
          </h1>
          <div className="subtitle">
            Подтвердите причину каждой остановки: сверьте сообщение станка с записью мастера
            {!isDay && pendingText(shift.data?.events)}
            {' · '}
            {shift.data?.context.source_title ?? ''}
          </div>
        </div>
        {/* показатели одной смены; в очереди дня их не показываем — они относились бы только к открытому событию */}
        {mt && !isDay && (
          <div className="head-kpis">
            {/* metrics.stop_seconds — длительность STOP из state_observations в плановом окне смены (shifts);
                решение мастера переносит минуты между причинами, но общий простой и OEE не меняет (ADR-0006).
                metrics.oee — как на экране 01 (metrics.py::compute) */}
            <div>
              <span>Простой</span>
              <b>{minutes(mt.stop_seconds)}</b>
            </div>
            <div>
              <span>OEE</span>
              <b>{pct(mt.oee)}</b>
            </div>
            <span className="muted small head-kpis-note">Решение меняет причину, а не эти числа</span>
          </div>
        )}
      </div>

      <HowTo />
      <div className="events-layout">
        <EventQueue
          status={status}
          onFilter={setFilter}
          rows={queue.data?.data ?? null}
          error={queue.error}
          source={source}
          scope={scopeQs}
          showShift={isDay}
          eventId={eventId}
        />

        <section className="detail">
          {detail.error && <ErrorBox error={detail.error} />}
          {!e && !detail.error && <Loading />}
          {e && (
            <EventDetailView
              key={e.id}
              event={e}
              org={org!}
              source={source}
              onChanged={refreshAll}
              queue={queue.data?.data ?? []}
              onNext={(id) => navigate(`/events/${id}${qs({ source, ...scopeQs, status: 'pending' })}`)}
            />
          )}
        </section>
      </div>
    </Shell>
  )
}
