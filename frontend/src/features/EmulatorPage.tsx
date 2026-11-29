/**
 * Раздел «Сценарии»: `/scenarios` — список сценариев и запуск эмулятора ТПА; `/scenarios/runs/:runId` —
 * живой экран прогона. Прогон сценария (`kind = 'scenario'`) показывает экран 06 (`ScenarioRunView`),
 * воспроизведение исторической смены (`kind = 'replay'`) — экран эмулятора ниже.
 *
 * Данные: `GET /shifts?source=training-01` (шаблоны), `GET /runs`, `GET /scenarios`, `POST /runs`,
 * `POST /scenarios/{id}/runs`; на экране прогона — `GET /runs/{id}`, `POST /runs/{id}/commands`
 * и `GET /shifts/{id}/analysis` воспроизводимой смены.
 *
 * Правила: эмулятор пишет события в отдельный источник через обычный приём событий — учебные данные
 * не меняются; управлять прогоном может только тот, кто его запустил (`can_control` от сервера);
 * кнопки запуска — по `/capabilities` (`runs.control_own`, `scenarios.create`).
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, ApiError, orgUrl, qs } from '../shared/api'
import { dateTime, int, minutes, pct, STATE_TITLES, time, timeSec } from '../shared/format'
import { IconArrow } from '../shared/icons'
import type { Analysis, RunInfo, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { CyclesChart, shiftChartProps, StateBar, StateLegend } from './charts'
import { ErrorBox, Loading } from './common'
import { ScenarioRunView } from './ScenarioRunView'

const RUN_STATUS: Record<string, string> = {
  running: 'Идёт',
  paused: 'Пауза',
  completed: 'Смена завершена',
  failed: 'Ошибка',
}

/** Шаблоны эмулятора — смены учебного набора; по умолчанию S01, как в макете. */
const TEMPLATE_SOURCE = 'training-01'
const DEFAULT_TEMPLATE = 'S01'
/** Скорости запуска: ×1 — реальное время, ×5000 — восьмичасовая смена примерно за 6 с. */
const START_SPEEDS = [1, 60, 600, 5000]
const DEFAULT_SPEED = 600
/** Скорость прогона сценария: многодневный сценарий должен проходить за минуты, а не за дни. */
const SCENARIO_SPEED = 5000
/** Длительность учебной смены для подсказки «смена ≈ …». */
const SHIFT_SECONDS = 8 * 3600
/** Опрос живого прогона: при ×600 и выше события идут потоком, график должен успевать за ними. */
const RUN_POLL_MS = 800

/** `/scenarios` — сценарии на несколько дней, запуск эмулятора ТПА и список прогонов. */
export function ScenariosPage() {
  const { org, caps } = useSession()
  const navigate = useNavigate()
  const shifts = useAsync(
    () => api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source: TEMPLATE_SOURCE })}`)),
    [org],
  )
  const runs = useAsync(() => api.get<{ data: RunInfo[] }>(orgUrl(org!, '/runs')), [org])
  const [template, setTemplate] = useState<string>('')
  const [speed, setSpeed] = useState(DEFAULT_SPEED)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const canRun = caps?.permissions['runs.control_own']?.any

  // пока пользователь ничего не выбрал — S01 (после загрузки списка шаблонов)
  const defaultTemplate = shifts.data?.data.find((s) => s.external_id === DEFAULT_TEMPLATE)
  const chosen = template || defaultTemplate?.id || ''

  async function start() {
    setBusy(true)
    setErr(null)
    try {
      const run = await api.post<RunInfo>(orgUrl(org!, '/runs'), { template_shift_id: chosen, speed })
      navigate(`/scenarios/runs/${run.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить эмулятор.')
      setBusy(false)
    }
  }

  return (
    <Shell crumbs={['Сценарии']}>
      <div className="page-head">
        <div>
          <h1>Сценарии</h1>
          <div className="subtitle">
            Эмулятор термопластавтомата: смена воспроизводится ускоренно, события поступают в систему по мере «работы»
            станка
          </div>
        </div>
      </div>
      <ScenarioList />
      <section className="panel emu-intro">
        <h2>Эмулятор ТПА</h2>
        <p className="muted">
          Эмулятор берёт исходные строки выбранной смены и отдаёт их системе в том порядке и в тот момент, когда станок
          сообщил бы о них: задание — в начале смены, смену состояния — в момент перехода, цикл — когда он закончился,
          запись мастера — по окончании её интервала, сводку брака — в конце смены. Всё попадает в отдельный источник
          через обычный приём событий, учебные данные не меняются.
        </p>
        {canRun ? (
          <div className="import-row">
            <label className="select">
              <span className="sr-only">Смена-шаблон</span>
              <select value={chosen} onChange={(e) => setTemplate(e.target.value)}>
                {shifts.data?.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.external_id} · {s.machine} · {s.product}
                  </option>
                ))}
              </select>
            </label>
            <div className="segmented" role="radiogroup" aria-label="Скорость">
              {START_SPEEDS.map((v) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={speed === v}
                  className={speed === v ? 'active' : ''}
                  onClick={() => setSpeed(v)}
                >
                  ×{v}
                </button>
              ))}
            </div>
            <span className="muted small">{speedHint(speed)}</span>
            <button className="btn btn-primary" onClick={start} disabled={busy || !chosen}>
              {busy ? 'Запуск…' : 'Запустить эмулятор'}
            </button>
          </div>
        ) : (
          <p className="muted">Запускать прогоны могут мастер, руководитель и технолог.</p>
        )}
        {err && <div className="alert alert-error">{err}</div>}
      </section>

      <section className="panel">
        <h2>Прогоны</h2>
        {runs.error && <ErrorBox error={runs.error} />}
        {runs.data && runs.data.data.length === 0 && <p className="muted">Прогонов ещё не было.</p>}
        {runs.data && runs.data.data.length > 0 && (
          <table className="table clickable">
            <thead>
              <tr>
                <th>Прогон</th>
                <th>Шаблон</th>
                <th>Статус</th>
                <th>Время смены</th>
                <th>Скорость</th>
                <th>Запустил</th>
                <th>Создан</th>
              </tr>
            </thead>
            <tbody>
              {runs.data.data.map((r) => (
                <tr key={r.id} onClick={() => navigate(`/scenarios/runs/${r.id}`)}>
                  <td>
                    <Link to={`/scenarios/runs/${r.id}`}>{r.source.title}</Link>
                  </td>
                  <td>
                    {r.kind === 'scenario'
                      ? `${r.scenario?.name} · ${r.machine}`
                      : `${r.template?.shift} · ${r.machine}`}
                  </td>
                  <td>{RUN_STATUS[r.status]}</td>
                  <td>
                    {timeSec(r.virtual_now)} ({pct(r.progress)})
                  </td>
                  <td>×{r.speed}</td>
                  <td>{r.owner}</td>
                  <td>{dateTime(r.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </Shell>
  )
}

/** Сколько реального времени займёт смена при выбранной скорости. */
function speedHint(speed: number) {
  const sec = SHIFT_SECONDS / speed
  if (sec >= 3600) return `смена ≈ ${Math.round(sec / 3600)} ч`
  if (sec >= 60) return `смена ≈ ${Math.round(sec / 60)} мин`
  return `смена ≈ ${Math.round(sec)} с`
}

/**
 * `/scenarios/runs/:runId` — живой экран прогона. Пока прогон идёт, прогон и анализ смены опрашиваются
 * каждые 0,8 с; на паузе и после завершения опрос останавливается.
 */
export function RunPage() {
  const { runId } = useParams()
  const { org } = useSession()
  const navigate = useNavigate()
  const run = useAsync(() => api.get<RunInfo>(orgUrl(org!, `/runs/${runId}`)), [org, runId])
  const shiftId = run.data?.replay_shift_id
  const analysis = useAsync(
    () => (shiftId ? api.get<Analysis>(orgUrl(org!, `/shifts/${shiftId}/analysis`)) : Promise.resolve(null)),
    [org, shiftId],
  )
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const live = run.data?.status === 'running'

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => {
      void run.reload(true)
      void analysis.reload(true)
    }, RUN_POLL_MS)
    return () => clearInterval(timer)
  }, [live, run, analysis])

  /** Команда прогону (`pause`, `resume`, `finish`, `speed`); сервер возвращает новое состояние прогона. */
  async function cmd(action: string, speed?: number) {
    setBusy(true)
    setErr(null)
    try {
      run.setData(await api.post<RunInfo>(orgUrl(org!, `/runs/${runId}/commands`), { action, speed }))
      await analysis.reload(true)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Команда не выполнена.')
    } finally {
      setBusy(false)
    }
  }

  /** Новый прогон с тем же шаблоном и скоростью; старый остаётся в списке прогонов. */
  async function restart() {
    if (!run.data?.template) return
    setBusy(true)
    try {
      const r = await api.post<RunInfo>(orgUrl(org!, '/runs'), {
        template_shift_id: run.data.template.shift_id,
        speed: run.data.speed,
      })
      navigate(`/scenarios/runs/${r.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить.')
    } finally {
      setBusy(false)
    }
  }

  if (run.error)
    return (
      <Shell crumbs={['Сценарии']}>
        <ErrorBox error={run.error} />
      </Shell>
    )
  if (!run.data)
    return (
      <Shell crumbs={['Сценарии']}>
        <Loading />
      </Shell>
    )
  const r = run.data
  if (r.kind === 'scenario') return <ScenarioRunView r={r} org={org!} setRun={run.setData} />
  const a = analysis.data
  // live есть только у идущей смены: до её конца брак и OEE неизвестны, показываем A и P на сейчас
  const lm = a?.metrics.live
  const mt = a?.metrics
  const src = qs({ source: r.source.slug })

  return (
    <Shell
      crumbs={[
        <Link key="s" to="/scenarios">
          Сценарии
        </Link>,
        r.source.title,
      ]}
    >
      <div className="page-head">
        <div>
          <h1>Эмулятор {r.machine}</h1>
          <div className="subtitle">
            Воспроизведение смены {r.template?.shift} в источник «{r.source.title}» · запустил {r.owner}
          </div>
        </div>
        <span className={`pill run-status run-${r.status}`}>
          <i /> {RUN_STATUS[r.status]}
        </span>
      </div>

      <section className="emu-top">
        <div className="clock">
          <span className="muted small">Время смены (виртуальное)</span>
          <b>{timeSec(r.virtual_now)}</b>
          <div className="progress" aria-label={`Прогресс ${pct(r.progress)}`}>
            <span style={{ width: `${Math.min(100, r.progress * 100)}%` }} />
          </div>
          <div className="progress-scale small muted">
            <span>{time(r.virtual_start)}</span>
            <span>
              событий {int(r.events_delivered)} из {int(r.events_total)}
            </span>
            <span>{time(r.virtual_end)}</span>
          </div>
        </div>
        <div className="emu-controls">
          {r.can_control && r.status !== 'completed' && r.status !== 'failed' && (
            <>
              <div className="segmented" role="radiogroup" aria-label="Скорость">
                {r.speeds.map((v) => (
                  <button
                    key={v}
                    role="radio"
                    aria-checked={r.speed === v}
                    className={r.speed === v ? 'active' : ''}
                    disabled={busy}
                    onClick={() => cmd('speed', v)}
                  >
                    ×{v}
                  </button>
                ))}
              </div>
              <div className="actions">
                {r.status === 'running' ? (
                  <button className="btn btn-ghost" onClick={() => cmd('pause')} disabled={busy}>
                    Пауза
                  </button>
                ) : (
                  <button className="btn btn-primary" onClick={() => cmd('resume')} disabled={busy}>
                    Продолжить
                  </button>
                )}
                <button className="btn btn-ghost" onClick={() => cmd('finish')} disabled={busy}>
                  До конца смены
                </button>
              </div>
            </>
          )}
          {r.can_control && (r.status === 'completed' || r.status === 'failed') && (
            <button className="btn btn-primary" onClick={restart} disabled={busy}>
              Новый прогон с теми же условиями
            </button>
          )}
          {!r.can_control && <p className="muted small">Управляет прогоном только тот, кто его запустил.</p>}
          {err && <div className="alert alert-error">{err}</div>}
          {r.error && <div className="alert alert-error">{r.error}</div>}
        </div>
      </section>

      {a && mt && (
        <section className="kpis">
          <div className="kpi">
            <span className="kpi-label">Состояние станка</span>
            <b className={`kpi-value small-value ${lm?.current_state === 'STOP' ? 'text-stop' : ''}`}>
              {lm?.current_state ? STATE_TITLES[lm.current_state] : r.status === 'completed' ? 'Смена закрыта' : '—'}
            </b>
            <span className="kpi-sub">{lm?.current_state_since ? `с ${timeSec(lm.current_state_since)}` : ' '}</span>
          </div>
          <div className="kpi">
            <span className="kpi-label">Произведено (по циклам)</span>
            <b className="kpi-value">{int(lm ? lm.produced_cycles : mt.produced)}</b>
            <span className="kpi-sub">
              {r.last_cycle ? `последний цикл №${r.last_cycle.no} · ${r.last_cycle.duration_s} с` : 'циклов ещё нет'}
            </span>
          </div>
          <div className="kpi">
            <span className="kpi-label">{lm ? 'Доступность на сейчас' : 'OEE'}</span>
            <b className="kpi-value">{lm ? pct(lm.availability, 1) : pct(mt.oee)}</b>
            <span className="kpi-sub">
              {lm
                ? `работа ${minutes(mt.run_seconds)} из ${minutes(lm.planned_elapsed_seconds)}`
                : `${pct(mt.availability, 1)} × ${pct(mt.performance)} × ${pct(mt.quality)}`}
            </span>
          </div>
          <div className="kpi">
            <span className="kpi-label">{lm ? 'Производительность' : 'Годные'}</span>
            <b className="kpi-value">{lm ? pct(lm.performance, 1) : int(mt.good)}</b>
            <span className="kpi-sub">
              {lm ? 'брак станет известен в конце смены' : `брак ${int(mt.rejected)} · недовыпуск ${int(mt.shortfall)}`}
            </span>
          </div>
        </section>
      )}

      <section className="grid-2">
        <div className="panel">
          <div className="panel-head">
            <h2>Смена по мере поступления событий</h2>
            {shiftId && (
              <Link className="link" to={`/shifts/${shiftId}${src}`}>
                Открыть обзор смены <IconArrow />
              </Link>
            )}
          </div>
          {!a && <p className="muted">Ожидание первых событий…</p>}
          {a && (
            <>
              <CyclesChart {...shiftChartProps(a)} />
              <div className="statebar-wrap">
                <StateBar states={a.states} start={a.context.start} end={a.context.end} />
                <StateLegend withUnknown={false} />
              </div>
              <div className="footnote">
                Остановок закрыто: {a.events.length}
                {a.events.length > 0 && (
                  <>
                    {' · '}
                    <Link to={`/events${qs({ source: r.source.slug, shift: shiftId, status: 'all' })}`}>
                      разобрать в «Событиях»
                    </Link>
                  </>
                )}
                {' · '}эпизодов замедления: {a.episodes.length}
              </div>
            </>
          )}
          {r.comparison && (
            <div className="compare">
              <h3>
                Итог прогона и исходная {r.template?.shift}{' '}
                {r.comparison.identical ? (
                  <span className="status status-ok">
                    <i /> совпадают
                  </span>
                ) : (
                  <span className="text-stop">есть расхождения</span>
                )}
              </h3>
              <table className="table compact">
                <thead>
                  <tr>
                    <th>Показатель</th>
                    <th className="num">Прогон</th>
                    <th className="num">Исходная смена</th>
                  </tr>
                </thead>
                <tbody>
                  {COMPARE_ROWS.map(([k, label, fmt]) => (
                    <tr key={k}>
                      <td>{label}</td>
                      <td className="num">{fmt(r.comparison!.keys[k].replay)}</td>
                      <td className="num">{fmt(r.comparison!.keys[k].template)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td>Остановок</td>
                    <td className="num">{r.comparison.stop_events.replay}</td>
                    <td className="num">{r.comparison.stop_events.template}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        <aside className="panel side feed-panel">
          <h3>Поступившие события</h3>
          <div className="feed-counts small muted">
            циклов {int(r.counts?.cycles ?? 0)} · состояний {int(r.counts?.state_changes ?? 0)} · сообщений{' '}
            {int(r.counts?.messages ?? 0)} · записей мастера {int(r.counts?.notes ?? 0)}
          </div>
          <ol className="feed">
            {r.feed?.map((f) => (
              <li key={f.seq} className={`feed-${f.type}`}>
                <span className="feed-time">{timeSec(f.available_at)}</span>
                <span>
                  <b>{f.title}</b> {f.text}
                </span>
              </li>
            ))}
          </ol>
          <p className="muted small">Циклы показаны счётчиком и на графике, чтобы лента не тонула в 720 строках.</p>
        </aside>
      </section>
    </Shell>
  )
}

/** Строки сверки «прогон ↔ исходная смена»: при честном воспроизведении все значения совпадают. */
const num = (v: number | null) => int(v)
const mins = (v: number | null) => minutes(v)
const p1 = (v: number | null) => pct(v, 1)
const COMPARE_ROWS: [string, string, (v: number | null) => string][] = [
  ['produced', 'Произведено, шт', num],
  ['rejected', 'Брак, шт', num],
  ['good', 'Годные, шт', num],
  ['shortfall', 'Недовыпуск, шт', num],
  ['run_seconds', 'Работа', mins],
  ['stop_seconds', 'Простой', mins],
  ['availability', 'Доступность', p1],
  ['performance', 'Производительность', p1],
  ['quality', 'Качество', p1],
  ['oee', 'OEE', p1],
]

/** Строка списка сценариев (`GET /scenarios`). */
interface ScenarioRow {
  id: string
  draft_id: string
  version: number
  name: string
  machine_id: string
  duration_days: number
  effects: { cycle_multiplier_end: number; reject_rate: number; raw_material_delays: boolean; signal_gaps: boolean }
  effects_origin: string
  author: string
  created_at: string
  runs: number
  own_draft: boolean
}

/** Сценарии на несколько дней: запуск (`runs.control_own`) и правка своего черновика. */
function ScenarioList() {
  const { org, caps } = useSession()
  const navigate = useNavigate()
  const list = useAsync(() => api.get<{ data: ScenarioRow[] }>(orgUrl(org!, '/scenarios')), [org])
  const canCreate = caps?.permissions['scenarios.create']?.any
  const canRun = caps?.permissions['runs.control_own']?.any
  const [err, setErr] = useState<string | null>(null)

  async function run(id: string) {
    setErr(null)
    try {
      const r = await api.post<RunInfo>(orgUrl(org!, `/scenarios/${id}/runs`), { speed: SCENARIO_SPEED })
      navigate(`/scenarios/runs/${r.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить.')
    }
  }

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Сценарии на несколько дней</h2>
        {canCreate && (
          <Link className="btn btn-primary" to="/scenarios/new">
            + Новый сценарий
          </Link>
        )}
      </div>
      <p className="muted small">
        Синтетические смены по проверенным условиям: виртуальные часы, прогноз на следующую смену и его проверка по
        факту.
      </p>
      {err && <div className="alert alert-error">{err}</div>}
      {list.data && list.data.data.length === 0 && (
        <p className="muted">{canCreate ? 'Создайте первый сценарий.' : 'Сценариев пока нет.'}</p>
      )}
      {list.data && list.data.data.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Сценарий</th>
              <th>Станок</th>
              <th>Дней</th>
              <th>Условия</th>
              <th>Автор</th>
              <th className="num">Прогонов</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.data.data.map((x) => (
              <tr key={x.id}>
                <td>
                  <b>{x.name}</b>{' '}
                  <span className="muted small">
                    v{x.version}
                    {x.effects_origin === 'ai' ? ' · с ИИ' : ''}
                  </span>
                </td>
                <td>{x.machine_id}</td>
                <td>{x.duration_days}</td>
                <td className="small">
                  {[
                    x.effects.cycle_multiplier_end > 1 ? `цикл до ×${x.effects.cycle_multiplier_end}` : null,
                    x.effects.raw_material_delays ? 'перебои сырья' : null,
                    x.effects.signal_gaps ? 'пропуски связи' : null,
                    `брак ${(x.effects.reject_rate * 100).toFixed(0)}%`,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                </td>
                <td>{x.author}</td>
                <td className="num">{x.runs}</td>
                <td className="row-actions">
                  {canRun && (
                    <button className="link" onClick={() => run(x.id)}>
                      Запустить
                    </button>
                  )}
                  {x.own_draft && (
                    <Link className="link" to={`/scenarios/new?draft=${x.draft_id}`}>
                      Изменить условия
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
