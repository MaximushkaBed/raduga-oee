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
import { RepairQueue } from './events/RepairQueue'
import { EventQueue } from './events/EventQueue'
import { HowTo } from './events/HowTo'
import { PeriodStops } from './events/PeriodStops'
import { ShiftSwitcher } from './events/ShiftSwitcher'
import { DayKpis, DaySwitcher } from './events/DayBoard'
import type { Summary } from './summary/types'
import { DEFAULT_FILTER } from './events/labels'
import { listContext, queueScope, scopeParams } from './events/scope'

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
  const { org, caps } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  if (
    org &&
    caps?.permissions['repairs.execute']?.any &&
    !search.has('shift') &&
    !search.has('date') &&
    !search.has('view') &&
    !search.has('status')
  )
    return <RepairQueue key={org + source} org={org} source={source} />
  if (org && search.get('view') === 'unreviewed' && !search.get('date') && !search.get('shift'))
    return <PeriodStops key={JSON.stringify([org, source, search.toString()])} org={org} source={source} />
  return <StopIndex />
}

function StopIndex() {
  const { org, caps } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  const shiftParam = search.get('shift')
  const day = search.get('date')
  const status = search.get('status') ?? DEFAULT_FILTER
  const { data, error, reload } = useAsync(async () => {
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
  const isStream = caps?.sources.some((s) => s.slug === source && s.kind === 'stream')
  // Без явной смены подписываемся на весь источник: первая остановка может появиться в следующей смене.
  const explicitScope = scopeParams(queueScope(search, null))
  useLiveUpdates(
    org,
    { queue_source: source, queue_shift: explicitScope.shift, queue_date: explicitScope.date },
    Boolean(isStream && !error && data?.events.length === 0),
    10000,
    () => reload(true),
  )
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
  return (
    <Navigate to={`/events/${data.events[0].id}${qs({ source, ...scope, status, ...listContext(search) })}`} replace />
  )
}

/** Сколько остановок смены ещё ждут решения мастера: всё, что не подтверждено. */
const waitingCount = (events: EventRow[]) => events.filter((e) => e.review_status !== 'confirmed').length

/** Очередь остановок смены слева и разбор выбранной справа. */
export function EventsPage() {
  const { eventId } = useParams()
  const { org, caps } = useSession()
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
  // очередь дня: итоги и список дней — из той же сводки, что «Обзор производства за день»
  const dayParam = scope.kind === 'day' ? scope.date : null
  const daySummary = useAsync(
    () =>
      dayParam ? api.get<Summary>(orgUrl(org!, `/overview${qs({ source, date: dayParam })}`)) : Promise.resolve(null),
    [org, source, dayParam],
  )

  const running = detail.data?.assessment?.status === 'running'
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
    await Promise.all([detail.reload(true), queue.reload(true), shift.reload(true), daySummary.reload(true)])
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
  const origin = listContext(search)
  const listUrl =
    origin.from === 'unreviewed' ? `/events${qs({ source, machine: origin.machine, view: 'unreviewed' })}` : null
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
      {listUrl && (
        <Link className="back" to={listUrl}>
          <IconBack /> К списку остановок
        </Link>
      )}
      {caps?.permissions['repairs.execute']?.any && (
        <Link className="back" to={`/events${qs({ source })}`}>
          К поручениям ремонтной службы
        </Link>
      )}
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
            {' · '}
            {shift.data?.context.source_title ?? ''}
          </div>
        </div>
        {/* выбор справа от заголовка, как источник и дата на «Обзоре»: из «Аналитики» приходят разбирать
            весь период, а очередь показывает одну смену или один день */}
        <div className="pickers">
          {isDay ? (
            daySummary.data && <DaySwitcher summary={daySummary.data} source={source} day={scope.date} />
          ) : (
            <ShiftSwitcher org={org!} source={source} shiftId={shiftId} />
          )}
        </div>
      </div>
      {isDay && daySummary.data && <DayKpis summary={daySummary.data} />}
      {/* показатели одной смены — тем же рядом карточек, что на обзоре смены; у очереди дня — свои итоги
          дня (DayKpis): показатели смены относились бы только к смене открытого события */}
      {mt && !isDay && (
        <section className="kpis kpis-3 events-kpis">
          {/* metrics.stop_seconds — длительность STOP из state_observations в плановом окне смены (shifts);
              решение мастера переносит минуты между причинами, но общий простой и OEE не меняет (ADR-0006) */}
          <div className="kpi">
            <span className="kpi-label">Простой</span>
            <b className="kpi-value">{minutes(mt.stop_seconds)}</b>
            <span className="kpi-sub">Решение меняет причину, а не минуты</span>
          </div>
          {/* metrics.oee — как на экране 01 (metrics.py::compute) */}
          <div className="kpi">
            <span className="kpi-label">OEE</span>
            <b className="kpi-value">{pct(mt.oee)}</b>
            <span className="kpi-sub">
              {mt.complete
                ? `${pct(mt.availability, 1)} × ${pct(mt.performance)} × ${pct(mt.quality)}`
                : 'нет полного покрытия'}
            </span>
          </div>
          {/* analysis.events[].review_status — статус разбора от сервера; «на проверке» — всё неподтверждённое */}
          {shift.data && (
            <div className={`kpi${waitingCount(shift.data.events) ? ' kpi-warm' : ''}`}>
              <span className="kpi-label">На проверке</span>
              <b className="kpi-value">
                {waitingCount(shift.data.events)} из {shift.data.events.length}
              </b>
              <span className="kpi-sub">
                {waitingCount(shift.data.events) ? 'остановок ждут решения мастера' : 'все остановки разобраны'}
              </span>
            </div>
          )}
        </section>
      )}

      <HowTo />
      <div className="events-layout">
        <EventQueue
          status={status}
          onFilter={setFilter}
          rows={queue.data?.data ?? null}
          error={queue.error}
          source={source}
          scope={{ ...scopeQs, ...origin }}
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
              refreshAssessment={() => detail.reload(true)}
              queue={queue.data?.data ?? []}
              onNext={(id) => navigate(`/events/${id}${qs({ source, ...scopeQs, status: 'pending', ...origin })}`)}
            />
          )}
        </section>
      </div>
    </Shell>
  )
}
