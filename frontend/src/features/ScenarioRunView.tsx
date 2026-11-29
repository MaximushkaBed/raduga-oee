/**
 * Экран 06 «Симуляция N дней» — `/scenarios/runs/:runId` для прогона по сценарию (`kind = 'scenario'`).
 * Данные: `RunInfo` от родителя (`RunPage` опрашивает его, пока прогон идёт), `GET /runs/{id}/forecast-view`
 * (наблюдения и прогнозы), команды — `POST /runs/{id}/commands`, повтор — `POST /scenarios/{version}/runs`.
 *
 * Правила экрана:
 * - прогноз выпускается только по полным сменам истории; пока их мало, вместо числа — сколько не хватает;
 * - на графике будущие смены — только ось расписания, значений до их наступления нет;
 * - «что влияет на прогноз» объясняется по поступившим событиям, а не по параметрам генератора;
 * - управлять прогоном может только его владелец (`can_control`), остальные видят отчёт.
 */
import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { api, ApiError, orgUrl, qs } from '../shared/api'
import { date, dateTime, int, timeSec } from '../shared/format'
import { IconArrow, IconSpark } from '../shared/icons'
import type { ForecastView, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { ForecastChart, ForecastLegend, type ChartDay } from './ForecastChart'

const RUN_STATUS: Record<string, string> = {
  running: 'Идёт',
  paused: 'Пауза',
  completed: 'Сценарий завершён',
  failed: 'Ошибка',
}

const DAY_MS = 86_400_000

/**
 * Расписание сценария для оси графика: D01…DNN с местными датами, по одной смене в день.
 * Счёт от полудня по Алматы: `toISOString()` берёт дату в UTC, и от полудня +05:00 она не съезжает
 * на соседний день (от полуночи съехала бы на предыдущий).
 */
export function scheduleDays(r: RunInfo): ChartDay[] {
  const scenario = r.scenario!
  const start = new Date(`${scenario.start_date}T12:00:00+05:00`)
  return Array.from({ length: scenario.days_total }, (_, i) => {
    const day = new Date(start.getTime() + i * DAY_MS)
    const iso = day.toISOString().slice(0, 10)
    return { shift: `D${String(i + 1).padStart(2, '0')}`, date: iso }
  })
}

/** Сколько реального времени осталось до конца прогона при текущей скорости. */
function wallEstimate(r: RunInfo) {
  const remaining = (new Date(r.virtual_end).getTime() - new Date(r.virtual_now).getTime()) / 1000 / r.speed
  if (remaining < 60) return `≈ ${Math.max(1, Math.round(remaining))} с до конца при ×${r.speed}`
  if (remaining < 3600) return `≈ ${Math.round(remaining / 60)} мин до конца при ×${r.speed}`
  return `≈ ${Math.round(remaining / 3600)} ч до конца при ×${r.speed}`
}

/**
 * Экран 06: прогон по сценарию с виртуальными часами, наблюдениями и прогнозом на следующую смену.
 * @param setRun кладёт ответ команды в состояние родителя, чтобы не ждать следующего опроса.
 */
export function ScenarioRunView({ r, org, setRun }: { r: RunInfo; org: string; setRun: (r: RunInfo) => void }) {
  const navigate = useNavigate()
  const view = useAsync(() => api.get<ForecastView>(orgUrl(org, `/runs/${r.id}/forecast-view`)), [org, r.id])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const s = r.scenario!
  const spec = s.spec
  const days = scheduleDays(r)
  const v = view.data
  const reload = view.reload

  // Прогноз выпускается в конце смены, поэтому forecast-view перечитываем не по таймеру, а когда
  // закрылась очередная смена или сменился статус прогона (данные `r` уже опрашивает RunPage).
  useEffect(() => {
    void reload(true)
  }, [s.days_done, r.status, reload])

  async function cmd(action: string, speed?: number) {
    setBusy(true)
    setErr(null)
    try {
      setRun(await api.post<RunInfo>(orgUrl(org, `/runs/${r.id}/commands`), { action, speed }))
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Команда не выполнена.')
    } finally {
      setBusy(false)
    }
  }

  /** Тот же сценарий, seed и дата начала — события повторятся один в один. */
  async function restart() {
    setBusy(true)
    try {
      const nr = await api.post<RunInfo>(orgUrl(org, `/scenarios/${s.version_id}/runs`), {
        speed: r.speed,
        seed: s.seed,
        start_date: s.start_date,
      })
      navigate(`/scenarios/runs/${nr.id}`)
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось запустить.')
    } finally {
      setBusy(false)
    }
  }

  const cur = v?.current
  const controls = r.can_control && r.status !== 'completed' && r.status !== 'failed'
  const lastObs = v?.observations[v.observations.length - 1]

  return (
    <Shell
      crumbs={[
        <Link key="s" to="/scenarios">
          Сценарии
        </Link>,
        s.name,
      ]}
    >
      <div className="page-head">
        <div>
          <div className="title-row">
            <h1>Симуляция {s.days_total} дн.</h1>
            <span className="chip-ro">Синтетический сценарий</span>
          </div>
          <div className="subtitle">
            {r.machine} · {s.name} · версия {s.version} · seed {s.seed}
          </div>
        </div>
        <div className="run-head">
          <b>
            День {s.day_now} из {s.days_total}
          </b>
          <span className={`run-status run-${r.status}`}>
            <i /> {RUN_STATUS[r.status]}
          </span>
          <span className="muted">
            {date(r.virtual_now.slice(0, 10))} · {timeSec(r.virtual_now)}
          </span>
          <Link className="btn btn-ghost" to="/scenarios/new">
            + Новый сценарий
          </Link>
        </div>
      </div>

      <section className="scen-run">
        <div>
          <div className="dark-panel">
            <div className="eyebrow lime">Прогноз выпуска</div>
            {cur ? (
              <>
                <h2 className="dark-title">
                  {cur.predicted_good < cur.target_good
                    ? `На смену ${cur.target_shift} ожидается недовыпуск`
                    : `На смену ${cur.target_shift} ожидается выполнение задания`}
                </h2>
                <div className="dark-kpis">
                  <div>
                    <span>Прогноз</span>
                    <b>{int(cur.predicted_good)} шт</b>
                  </div>
                  <div>
                    <span>Задание</span>
                    <b>{int(cur.target_good)} шт</b>
                  </div>
                  <div>
                    <span>Диапазон</span>
                    <b>
                      {int(cur.range_low)}–{int(cur.range_high)} шт
                    </b>
                  </div>
                </div>
              </>
            ) : (
              <>
                <h2 className="dark-title">
                  {r.status === 'completed' ? 'Сценарий завершён: новых прогнозов нет' : 'Прогноз ещё не выпущен'}
                </h2>
                {v && v.history_needed > 0 && (
                  <p className="dark-muted">
                    Нужно минимум {v.min_history} полных смены истории, сейчас не хватает {v.history_needed}. Прогноз не
                    выдаётся по недостаточным данным.
                  </p>
                )}
              </>
            )}
            <div className="dark-sub">Годных изделий / смену</div>
            {v && <ForecastChart days={days} view={v} target={spec.baseline.target_good} highlight={cur?.id} />}
            <ForecastLegend />
            <div className="dark-muted small">
              {cur
                ? `Прогноз выпущен ${dateTime(cur.issued_at)} по ${cur.n_observations} полным сменам · модель ${cur.model_version}`
                : `Модель ${v?.model_version ?? ''}: тренд по последним полным сменам, прогноз — на одну смену вперёд`}
            </div>
          </div>

          <div className="timeline-card">
            <div className="progress big" aria-label={`День ${s.day_now} из ${s.days_total}`}>
              <span style={{ width: `${Math.min(100, r.progress * 100)}%` }} />
            </div>
            <div className="progress-scale small muted">
              <span>1 день</span>
              <span>
                закрыто смен: {s.days_done} · событий {int(r.events_delivered)} из {int(r.events_total)}
              </span>
              <span>{s.days_total} день</span>
            </div>
            {controls ? (
              <div className="controls-row">
                {r.status === 'running' ? (
                  <button className="btn btn-dark" onClick={() => cmd('pause')} disabled={busy}>
                    ❚❚ Пауза
                  </button>
                ) : (
                  <button className="btn btn-dark" onClick={() => cmd('resume')} disabled={busy}>
                    ▶ Продолжить
                  </button>
                )}
                <button className="btn btn-ghost" onClick={() => cmd('next_shift')} disabled={busy}>
                  {busy ? 'Обработка…' : 'Следующая смена →'}
                </button>
                <div className="segmented" role="radiogroup" aria-label="Скорость">
                  {r.speeds.map((x) => (
                    <button
                      key={x}
                      role="radio"
                      aria-checked={r.speed === x}
                      className={r.speed === x ? 'active lime' : ''}
                      disabled={busy}
                      onClick={() => cmd('speed', x)}
                    >
                      ×{x}
                    </button>
                  ))}
                </div>
                <span className="muted small">{wallEstimate(r)}</span>
              </div>
            ) : r.can_control ? (
              <div className="controls-row">
                <button className="btn btn-primary" onClick={restart} disabled={busy}>
                  Новый прогон с теми же условиями
                </button>
              </div>
            ) : (
              <p className="muted small">
                Прогон запустил {r.owner}: управление доступно только ему, отчёт — в вашей области.
              </p>
            )}
            {err && <div className="alert alert-error">{err}</div>}
            {r.error && <div className="alert alert-error">{r.error}</div>}
          </div>
        </div>

        <aside className="scen-side">
          <div className="panel-head">
            <h2>Сценарий</h2>
            {s.effects_origin === 'ai' && (
              <span className="badge-ai">
                <IconSpark width={14} height={14} /> Составлен с ИИ
              </span>
            )}
          </div>
          <dl className="kv">
            <div>
              <dt>Длительность</dt>
              <dd>{s.days_total} дн.</dd>
            </div>
            <div>
              <dt>Оборудование</dt>
              <dd>{spec.machine_id}</dd>
            </div>
            <div>
              <dt>График</dt>
              <dd>1 смена в день, {spec.schedule.start_local}</dd>
            </div>
            <div>
              <dt>Норматив</dt>
              <dd>
                {spec.baseline.ideal_cycle_s} с × {spec.baseline.active_cavities}, задание{' '}
                {int(spec.baseline.target_good)}
              </dd>
            </div>
          </dl>
          <h3>Условия</h3>
          <div className="chips-ro">
            {spec.effects.cycle_multiplier_end > 1 && (
              <span>Замедление цикла до ×{spec.effects.cycle_multiplier_end}</span>
            )}
            {spec.effects.raw_material_delays && <span>Перебои сырья</span>}
            {spec.effects.signal_gaps && <span>Пропуски связи</span>}
            <span>Брак {(spec.effects.reject_rate * 100).toFixed(0)}%</span>
          </div>
          {s.description && <p className="muted small">«{s.description}»</p>}

          <h3>Что влияет на прогноз</h3>
          {v && v.factors.length > 0 ? (
            <ul className="factors">
              {v.factors.map((f, i) => (
                <li key={i}>
                  {/* kind с сервера: *_up — рост, incomplete — неполные смены исключены, прочее — нейтрально */}
                  <span className="arrow">{f.kind.endsWith('up') ? '↗' : f.kind === 'incomplete' ? '⚠' : '→'}</span>
                  {f.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">Пока мало наблюдений для выводов.</p>
          )}
          <p className="muted small">Объяснение основано на поступивших событиях, а не на параметрах генератора.</p>
          {lastObs && (
            <Link className="link" to={`/shifts${qs({ source: r.source.slug })}`}>
              Открыть наблюдения <IconArrow />
            </Link>
          )}

          <h3>Проверка прогноза</h3>
          {v && v.summary.issued > 0 ? (
            <>
              <p className="small">
                Проверено {v.summary.evaluated}, в диапазоне {v.summary.in_range}, ожидают {v.summary.pending}
                {v.summary.deferred > 0 && `, отложено ${v.summary.deferred} (неполные данные)`}.
              </p>
              {/* отчёт по текущему прогнозу, а после завершения — по последнему выпущенному */}
              <Link className="link" to={`/forecasts/${(cur ?? v.forecasts[v.forecasts.length - 1]).id}`}>
                Отчёт прогона <IconArrow />
              </Link>
            </>
          ) : (
            <p className="muted small">Сравним с результатом, когда поступят новые данные.</p>
          )}
        </aside>
      </section>
    </Shell>
  )
}
