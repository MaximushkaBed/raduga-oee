/**
 * Экран 03 «События и остановка» — `/events/:eventId?source=…&shift=…&status=pending|needs_clarification|confirmed|all`.
 * Данные: `GET /events/{id}` (остановка, доказательства, история), `GET /events?shift&status` (очередь слева),
 * `GET /shifts/{id}/analysis` (простой и OEE в шапке); действия — `POST /events/{id}/assessments`
 * (анализ ИИ), `PUT /events/{id}/decision` (решение мастера), `GET /sources/{s}/records` (исходная строка).
 *
 * Правила экрана:
 * - ИИ только предлагает категорию; окончательное решение — мастер. Без права `decide` блок выбора не
 *   показывается вовсе, а не выглядит рабочим (ТЗ: не показывать неработающее подтверждение);
 * - кнопки берутся из `permissions` события, но решение всё равно проверяет сервер (ADR-0007);
 * - фильтр, смена и источник живут в адресе: переход между строками очереди их сохраняет;
 * - пока анализ выполняется, событие опрашивается каждые 1,5 с.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, ApiError, orgUrl, qs } from '../shared/api'
import { CATEGORIES, CATEGORY_TITLES, dateTime, minutes, pct, range, time, timeSec } from '../shared/format'
import { IconArrow, IconBack, IconMachine, IconSpark, IconUser } from '../shared/icons'
import type { Analysis, EventDetail, EventRow, RawRecord, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { StateBar } from './charts'
import { Empty, ErrorBox, Loading } from './common'

/** Опрос события, пока выполняется анализ ИИ: мастер ждёт ответа на экране, поэтому интервал короткий. */
const ASSESSMENT_POLL_MS = 1500
/** Окно ленты состояний вокруг остановки: видно, что было до и после неё. */
const WINDOW_BEFORE_MS = 40 * 60_000
const WINDOW_AFTER_MS = 50 * 60_000

const FILTERS = [
  ['pending', 'На проверке'],
  ['needs_clarification', 'Нужно уточнить'],
  ['confirmed', 'Подтверждены'],
  ['all', 'Все'],
] as const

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
  const status = search.get('status') ?? 'pending'
  const { data, error } = useAsync(async () => {
    let shift = shiftParam
    if (!shift) {
      const shifts = await api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source })}`))
      shift = (shifts.data.find((s) => s.pending_events > 0) ?? shifts.data[0])?.id ?? null
    }
    if (!shift) return { shift: null, events: [] as EventRow[] }
    const ev = await api.get<{ data: EventRow[] }>(orgUrl(org!, `/events${qs({ source, shift, status })}`))
    const all = ev.data.length
      ? ev.data
      : (await api.get<{ data: EventRow[] }>(orgUrl(org!, `/events${qs({ source, shift, status: 'all' })}`))).data
    return { shift, events: all }
  }, [org, source, shiftParam, status])
  if (error)
    return (
      <Shell crumbs={['События']}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!data)
    return (
      <Shell crumbs={['События']}>
        <Loading />
      </Shell>
    )
  if (!data.events.length)
    return (
      <Shell crumbs={['События']}>
        <Empty title="Событий нет" text="В выбранной смене нет остановок." />
      </Shell>
    )
  return <Navigate to={`/events/${data.events[0].id}${qs({ source, shift: data.shift, status })}`} replace />
}

/** Очередь остановок смены слева и разбор выбранной справа. */
export function EventsPage() {
  const { eventId } = useParams()
  const { org } = useSession()
  const [search, setSearch] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const status = search.get('status') ?? 'pending'

  const detail = useAsync(() => api.get<EventDetail>(orgUrl(org!, `/events/${eventId}`)), [org, eventId])
  // смена из адреса, а при прямой ссылке на событие — из самого события
  const shiftId = search.get('shift') ?? detail.data?.shift_id ?? null
  const queue = useAsync(
    () =>
      shiftId
        ? api.get<{ data: EventRow[] }>(orgUrl(org!, `/events${qs({ source, shift: shiftId, status })}`))
        : Promise.resolve({ data: [] }),
    [org, source, shiftId, status],
  )
  const shift = useAsync(
    () => (shiftId ? api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)) : Promise.resolve(null)),
    [org, shiftId],
  )

  // Пока анализ выполняется — опрашиваем событие.
  const running = detail.data?.assessment?.status === 'running'
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void detail.reload(true), ASSESSMENT_POLL_MS)
    return () => clearInterval(timer)
  }, [running, detail])
  // Когда анализ закончился, обновляем очередь и шапку: в них тоже видна предложенная категория.
  const wasRunning = useRef(false)
  useEffect(() => {
    if (wasRunning.current && !running) {
      void queue.reload(true)
      void shift.reload(true)
    }
    wasRunning.current = running
  }, [running, queue, shift])

  const refreshAll = async () => {
    await Promise.all([detail.reload(true), queue.reload(true), shift.reload(true)])
  }

  const setFilter = (s: string) => {
    const next = new URLSearchParams(search)
    next.set('status', s)
    setSearch(next, { replace: true })
  }

  const e = detail.data
  const crumbs = [
    <Link key="s" to={shiftId ? `/shifts/${shiftId}${qs({ source })}` : '/overview'}>
      Смена {e?.shift ?? ''}
    </Link>,
    'События',
  ]
  const mt = shift.data?.metrics

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to={shiftId ? `/shifts/${shiftId}${qs({ source })}` : '/overview'}>
        <IconBack /> К обзору смены
      </Link>
      <div className="page-head">
        <div>
          <h1>События смены {e?.shift ?? ''}</h1>
          <div className="subtitle">
            Остановки и их причины · {shift.data?.context.source_title ?? ''} · {e?.machine ?? ''}
          </div>
        </div>
        {mt && (
          <div className="head-kpis">
            <div>
              <span>Простой</span>
              <b>{minutes(mt.stop_seconds)}</b>
            </div>
            <div>
              <span>OEE</span>
              <b>{pct(mt.oee)}</b>
            </div>
          </div>
        )}
      </div>

      <div className="events-layout">
        <section className="queue" aria-label="Очередь остановок">
          <div className="chips" role="group" aria-label="Фильтр статуса">
            {FILTERS.map(([k, label]) => (
              <button
                key={k}
                className={`chip${status === k ? ' active' : ''}`}
                onClick={() => setFilter(k)}
                aria-pressed={status === k}
              >
                {label}
              </button>
            ))}
          </div>
          {queue.error && <ErrorBox error={queue.error} />}
          {queue.data && queue.data.data.length === 0 && <p className="muted small">Нет событий с этим статусом.</p>}
          <ul>
            {queue.data?.data.map((q) => (
              <li key={q.id}>
                <Link
                  to={`/events/${q.id}${qs({ source, shift: shiftId, status })}`}
                  className={`queue-item${q.id === eventId ? ' active' : ''}`}
                >
                  <IconSpark width={18} height={18} className="muted" />
                  <span className="qi-body">
                    <b>
                      {range(q.start, q.end)} · {minutes(q.duration_seconds)}
                      {q.decision
                        ? ` · ${q.decision.category_title}`
                        : q.assessment?.category_title
                          ? ` · ${q.assessment.category_title}`
                          : ''}
                    </b>
                    <span className="muted small">
                      {q.decision
                        ? `Решение мастера · ${q.decision.author}`
                        : q.assessment
                          ? aiStatusShort(q)
                          : 'Анализ не выполнен'}
                    </span>
                  </span>
                  <span className={`ring ring-${q.review_status}`} aria-label={reviewTitle(q.review_status)} />
                </Link>
              </li>
            ))}
          </ul>
        </section>

        <section className="detail">
          {detail.error && <ErrorBox error={detail.error} />}
          {!e && !detail.error && <Loading />}
          {e && (
            <EventDetailView
              key={e.id}
              e={e}
              org={org!}
              source={source}
              onChanged={refreshAll}
              queue={queue.data?.data ?? []}
              onNext={(id) => navigate(`/events/${id}${qs({ source, shift: shiftId, status: 'pending' })}`)}
            />
          )}
        </section>
      </div>
    </Shell>
  )
}

/** Короткий статус анализа ИИ для строки очереди. */
function aiStatusShort(q: EventRow) {
  const s = q.assessment?.status
  return s === 'running'
    ? 'Анализ выполняется…'
    : s === 'error'
      ? 'Ошибка анализа'
      : s === 'insufficient_evidence'
        ? 'Недостаточно свидетельств'
        : s === 'needs_clarification'
          ? 'ИИ: нужно уточнить'
          : 'Предложение ИИ'
}

/** Подпись статуса разбора остановки. */
function reviewTitle(s: string) {
  return s === 'confirmed'
    ? 'Подтверждено'
    : s === 'needs_clarification'
      ? 'Нужно уточнить'
      : s === 'needs_review'
        ? 'Нужен пересмотр'
        : 'На проверке'
}

/**
 * Разбор одной остановки: лента состояний вокруг неё, доказательства, анализ ИИ и решение мастера.
 * Монтируется заново на каждое событие (`key`), чтобы черновик решения не перетекал между событиями.
 */
function EventDetailView({
  e,
  org,
  source,
  onChanged,
  queue,
  onNext,
}: {
  e: EventDetail
  org: string
  source: string
  onChanged: () => Promise<void>
  queue: EventRow[]
  onNext: (id: string) => void
}) {
  const [raw, setRaw] = useState<{ ev: string; data?: RawRecord; error?: string } | null>(null)
  const [askError, setAskError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)

  const windowStart = new Date(new Date(e.start).getTime() - WINDOW_BEFORE_MS).toISOString()
  const windowEnd = new Date(new Date(e.end).getTime() + WINDOW_AFTER_MS).toISOString()

  /** Исходная строка CSV для записи-доказательства («Открыть в источнике»). */
  async function openRaw(recordId: string, schema: string) {
    setRaw({ ev: recordId })
    try {
      const r = await api.get<{ data: RawRecord[] }>(
        orgUrl(org, `/sources/${source}/records${qs({ schema, record_id: recordId, shift: e.shift })}`),
      )
      setRaw({ ev: recordId, data: r.data[0] })
    } catch (err) {
      setRaw({ ev: recordId, error: err instanceof ApiError ? err.message : 'Не удалось открыть запись.' })
    }
  }

  /** Запускает анализ ИИ; дальше ход анализа подхватывает опрос в `EventsPage`. */
  async function ask() {
    setAsking(true)
    setAskError(null)
    try {
      await api.post(orgUrl(org, `/events/${e.id}/assessments`))
      await onChanged()
    } catch (err) {
      setAskError(err instanceof ApiError ? err.message : 'Не удалось запустить анализ.')
    } finally {
      setAsking(false)
    }
  }

  const as = e.assessment
  return (
    <>
      <div className="detail-head">
        <h2>Остановка {range(e.start, e.end)}</h2>
        <div className="detail-meta">
          <span
            className={`status status-${e.review_status === 'confirmed' ? 'ok' : e.review_status === 'needs_clarification' || e.review_status === 'needs_review' ? 'warn' : 'pending'} pill`}
          >
            <i /> {reviewTitle(e.review_status)}
          </span>
          <span className="muted">Длительность</span> <b>{minutes(e.duration_seconds)}</b>
        </div>
      </div>
      <StateBar states={e.states} start={windowStart} end={windowEnd} highlight={e.record_id} showTimes />

      <h3>Доказательства</h3>
      {e.evidence.length === 0 && (
        <p className="muted">Нет сообщений станка и записей мастера, связанных с этой остановкой.</p>
      )}
      <ul className="evidence">
        {e.evidence.map((r) => (
          <li key={r.record_id}>
            <span className="ev-icon">{r.kind === 'controller_message' ? <IconMachine /> : <IconUser />}</span>
            <div className="ev-body">
              <b>
                {r.kind === 'controller_message'
                  ? 'Станок'
                  : r.origin === 'user'
                    ? (r.author ?? 'Сотрудник')
                    : 'Мастер'}{' '}
                · {r.time ? timeSec(r.time) : `${time(r.start!)}–${time(r.end!)}`}
              </b>
              <span>{r.text}</span>
              <span className="muted small">{r.record_id}</span>
            </div>
            {e.permissions.raw_read && r.origin !== 'user' && (
              <button className="link" onClick={() => openRaw(r.record_id, r.schema)}>
                Открыть в источнике <IconArrow />
              </button>
            )}
          </li>
        ))}
      </ul>
      {raw && (
        <div className="raw" role="dialog" aria-label="Исходная запись">
          <div className="raw-head">
            <b>Исходная запись {raw.ev}</b>
            <button className="btn btn-ghost" onClick={() => setRaw(null)}>
              Закрыть
            </button>
          </div>
          {raw.error && <div className="alert alert-error">{raw.error}</div>}
          {raw.data && (
            <>
              <div className="muted small">
                Файл {raw.data.filename}, строка {raw.data.row} · пакет импорта {raw.data.batch_id.slice(0, 8)}
              </div>
              <table className="table compact">
                <tbody>
                  {Object.entries(raw.data.payload).map(([k, v]) => (
                    <tr key={k}>
                      <th>{k}</th>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
          {!raw.data && !raw.error && <div className="muted">Загрузка…</div>}
        </div>
      )}

      <AiBlock e={e} asking={asking} askError={askError} onAsk={ask} />

      <DecisionBlock
        e={e}
        org={org}
        onSaved={onChanged}
        queue={queue}
        onNext={onNext}
        suggested={as && (as.status === 'proposed' || as.status === 'needs_clarification') ? as.category : null}
      />
    </>
  )
}

/**
 * Блок «Анализ ИИ»: не выполнялся / выполняется / ошибка / предложение. Ошибка модели не блокирует
 * ручное решение мастера. Кнопка запроса — только при праве `ask_ai`.
 */
function AiBlock({
  e,
  asking,
  askError,
  onAsk,
}: {
  e: EventDetail
  asking: boolean
  askError: string | null
  onAsk: () => void
}) {
  const as = e.assessment
  const canAsk = e.permissions.ask_ai
  const button = (label: string) =>
    canAsk && (
      <button className="btn btn-ghost" onClick={onAsk} disabled={asking}>
        {asking ? 'Запуск…' : label}
      </button>
    )

  let body
  if (!as) {
    body = (
      <>
        <div className="ai-title">Анализ ИИ ещё не выполнялся</div>
        <p className="muted">
          Модель получит{' '}
          {e.evidence.length ? e.evidence.map((x) => x.record_id).join(' и ') : 'пустой список свидетельств'} и
          предложит категорию.
        </p>
        {button('Запросить анализ ИИ')}
      </>
    )
  } else if (as.status === 'running') {
    body = <div className="ai-title">Анализ выполняется…</div>
  } else if (as.status === 'error') {
    body = (
      <>
        <div className="ai-title text-stop">Не удалось выполнить анализ</div>
        <p>{as.error?.message}</p>
        <p className="muted small">Свидетельства и ручное решение мастера доступны без анализа.</p>
        {button('Повторить анализ')}
      </>
    )
  } else {
    const title =
      as.status === 'insufficient_evidence'
        ? 'Недостаточно свидетельств'
        : as.status === 'needs_clarification'
          ? `Нужно уточнить${as.category_title ? ` · вероятно ${as.category_title}` : ''}`
          : `Предложение ИИ: ${as.category_title}`
    body = (
      <>
        <div className="ai-title">{title}</div>
        <p>{as.explanation}</p>
        <div className="muted small">
          Опирается на {as.evidence_ids.join(', ') || '—'} · {as.served_model ?? as.model} · {as.prompt_version} ·{' '}
          {dateTime(as.finished_at ?? as.created_at)}
          {as.stale && ' · свидетельства изменились после анализа'}
        </div>
        {button('Повторить анализ')}
      </>
    )
  }
  return (
    <div className={`ai-block${as?.status === 'error' ? ' error' : ''}`} aria-live="polite">
      <IconSpark width={26} height={26} className="ai-icon" />
      <div>
        {body}
        {askError && <div className="alert alert-error">{askError}</div>}
      </div>
    </div>
  )
}

/**
 * Решение мастера о причине остановки.
 *
 * - Без права `decide` — только просмотр сохранённого решения.
 * - Если ИИ предложил категорию, она предвыбрана: «Подтвердить» сохраняет её, «Изменить причину»
 *   переводит фокус в выбор. Комментарий появляется, когда выбор отличается от предложения или решения.
 * - `expected_version` — оптимистичная блокировка: если событие успели изменить (новое решение,
 *   новые свидетельства), сервер отвечает 409 и предлагается «Обновить данные».
 * - `Idempotency-Key` создаётся один раз на попытку сохранения и переиспользуется при повторе после
 *   сетевой ошибки, чтобы двойная отправка не создала две ревизии. После успеха или 409 ключ
 *   сбрасывается: следующее сохранение — уже другое намерение.
 */
function DecisionBlock({
  e,
  org,
  onSaved,
  queue,
  onNext,
  suggested,
}: {
  e: EventDetail
  org: string
  onSaved: () => Promise<void>
  queue: EventRow[]
  onNext: (id: string) => void
  suggested: string | null
}) {
  const current = e.decision
  const [editing, setEditing] = useState(!current)
  const [choice, setChoice] = useState<string | null>(current?.category ?? suggested)
  const [comment, setComment] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ msg: string; conflict: boolean } | null>(null)
  const [justSaved, setJustSaved] = useState(false)
  const idemKey = useRef<string | null>(null)
  const radios = useRef<HTMLDivElement>(null)

  // предложение ИИ может прийти позже монтирования (анализ закончился) — тогда предвыбираем его
  useEffect(() => {
    if (!current && choice === null && suggested) setChoice(suggested)
  }, [suggested, current, choice])

  const differs = choice !== null && choice !== (current?.category ?? suggested)
  const nextPending = useMemo(() => queue.find((q) => q.id !== e.id && q.review_status !== 'confirmed'), [queue, e.id])

  if (!e.permissions.decide) {
    return (
      <div className="decision">
        <h3>Решение мастера</h3>
        {current ? (
          <p>
            <b>{current.category_title}</b> · {current.author}, {dateTime(current.created_at)}
            {current.comment && <> — «{current.comment}»</>}
          </p>
        ) : (
          <p className="muted">Решение не сохранено. Подтверждать причину может мастер этого участка.</p>
        )}
      </div>
    )
  }

  async function save() {
    if (!choice) return
    setSaving(true)
    setError(null)
    idemKey.current ??= crypto.randomUUID()
    try {
      await api.put(
        orgUrl(org, `/events/${e.id}/decision`),
        { category: choice, comment: comment || null, expected_version: e.version },
        { 'Idempotency-Key': idemKey.current },
      )
      idemKey.current = null
      setJustSaved(true)
      setEditing(false)
      setComment('')
      await onSaved()
    } catch (err) {
      const conflict = err instanceof ApiError && err.status === 409
      setError({ msg: err instanceof ApiError ? err.message : 'Не удалось сохранить решение.', conflict })
      if (conflict) idemKey.current = null
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="decision">
      <h3>Решение мастера</h3>
      {current && !editing ? (
        <>
          {justSaved && (
            <div className="alert alert-ok" role="status">
              Решение сохранено
            </div>
          )}
          <p className="decision-current">
            <b>{current.category_title}</b> · {current.author}, {dateTime(current.created_at)} · версия{' '}
            {current.revision}
            {current.comment && <> — «{current.comment}»</>}
          </p>
          <div className="actions">
            {nextPending && (
              <button className="btn btn-primary" onClick={() => onNext(nextPending.id)}>
                Следующая на проверке
              </button>
            )}
            <button className="btn btn-ghost" onClick={() => setEditing(true)}>
              Изменить решение
            </button>
            <Link className="btn btn-ghost" to={`/shifts/${e.shift_id}`}>
              К обзору смены
            </Link>
          </div>
        </>
      ) : (
        <>
          <div className="muted">
            Причина остановки{' '}
            {current ? `(сохранена версия ${current.revision}: ${current.category_title})` : '(вердикт не сохранён)'}
          </div>
          <div className="radios" role="radiogroup" aria-label="Категория причины" ref={radios}>
            {CATEGORIES.map((c) => (
              <label key={c} className={`radio${choice === c ? ' checked' : ''}`}>
                <input type="radio" name="category" value={c} checked={choice === c} onChange={() => setChoice(c)} />
                {CATEGORY_TITLES[c]}
              </label>
            ))}
          </div>
          {(differs || current) && (
            <label className="comment">
              Комментарий
              <textarea
                value={comment}
                onChange={(ev) => setComment(ev.target.value)}
                maxLength={1000}
                rows={2}
                placeholder="Почему причина отличается от предложения"
              />
            </label>
          )}
          {error && (
            <div className="alert alert-error" role="alert">
              {error.msg}
              {error.conflict && (
                <button className="btn btn-ghost" onClick={() => void onSaved()}>
                  Обновить данные
                </button>
              )}
            </div>
          )}
          <div className="actions">
            {!differs && suggested && !current ? (
              <>
                <button className="btn btn-primary" onClick={save} disabled={saving || !choice}>
                  {saving ? 'Сохранение…' : 'Подтвердить'}
                </button>
                <button
                  className="btn btn-ghost"
                  onClick={() => radios.current?.querySelector<HTMLInputElement>('input:not(:checked)')?.focus()}
                >
                  Изменить причину
                </button>
              </>
            ) : (
              <button className="btn btn-primary" onClick={save} disabled={saving || !choice}>
                {saving ? 'Сохранение…' : 'Сохранить решение'}
              </button>
            )}
            {current && (
              <button className="btn btn-ghost" onClick={() => setEditing(false)}>
                Отмена
              </button>
            )}
          </div>
        </>
      )}
      {e.decision_history.length > 0 && (
        <details className="history">
          <summary>История решений ({e.decision_history.length})</summary>
          <ol>
            {e.decision_history.map((d) => (
              <li key={d.id}>
                v{d.revision}: <b>{d.category_title}</b> — {d.author}, {dateTime(d.created_at)}
                {d.comment && <> — «{d.comment}»</>}
              </li>
            ))}
          </ol>
          {e.assessment_history.length > 0 && (
            <>
              <div className="muted small">Оценки ИИ</div>
              <ol>
                {e.assessment_history.map((a) => (
                  <li key={a.id} className="small">
                    {dateTime(a.created_at)} ·{' '}
                    {a.status === 'error'
                      ? `ошибка: ${a.error?.code}`
                      : `${a.status}${a.category_title ? `: ${a.category_title}` : ''}`}{' '}
                    · {a.served_model ?? a.model}
                  </li>
                ))}
              </ol>
            </>
          )}
        </details>
      )}
    </div>
  )
}
