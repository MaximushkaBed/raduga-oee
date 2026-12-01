/**
 * Экран 06 «Симуляция N дней» — `/scenarios/runs/:runId` для прогона по сценарию; прогон обновляет `RunPage`.
 * Прогноз — только по полным сменам истории; пока их мало, вместо числа — сколько не хватает.
 * Будущие смены на графике — только ось расписания. «Что влияет на прогноз» — по поступившим
 * событиям, а не по параметрам генератора. Управляет прогоном только владелец (`can_control`).
 */
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { Shell } from '../../app/Shell'
import { api, orgUrl, qs } from '../../shared/api'
import { dateTime, int } from '../../shared/format'
import { IconArrow, IconSpark } from '../../shared/icons'
import { STOP_PROFILE_LABELS } from '../../shared/stopProfiles'
import type { ForecastView, RunInfo } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { ForecastChart, ForecastLegend, scheduleDays } from '../charts'
import { RunHead } from './RunHead'
import { useRunCommands } from './useRunCommands'

/** Сколько реального времени осталось до конца прогона при текущей скорости. */
function wallEstimate(r: RunInfo) {
  const remaining = (new Date(r.virtual_end).getTime() - new Date(r.virtual_now).getTime()) / 1000 / r.speed
  if (remaining < 60) return `≈ ${Math.max(1, Math.round(remaining))} с до конца при ×${r.speed}`
  if (remaining < 3600) return `≈ ${Math.round(remaining / 60)} мин до конца при ×${r.speed}`
  return `≈ ${Math.round(remaining / 3600)} ч до конца при ×${r.speed}`
}

/**
 * Экран 06: прогон по сценарию с виртуальными часами, наблюдениями и прогнозом на следующую смену.
 * @param setRun кладёт ответ команды в состояние родителя, чтобы не ждать следующего обновления.
 */
export function ScenarioRunView({ run, org, setRun }: { run: RunInfo; org: string; setRun: (r: RunInfo) => void }) {
  const view = useAsync(() => api.get<ForecastView>(orgUrl(org, `/runs/${run.id}/forecast-view`)), [org, run.id])
  const s = run.scenario!
  // тот же сценарий, seed и дата начала — события повторятся один в один
  const { busy, err, cmd, restart } = useRunCommands(org, run.id, setRun, {
    path: `/scenarios/${s.version_id}/runs`,
    body: { speed: run.speed, seed: s.seed, start_date: s.start_date },
  })
  const spec = s.spec
  const days = scheduleDays(run)
  const v = view.data
  const reload = view.reload

  // Прогноз выпускается в конце смены, поэтому forecast-view перечитываем не по таймеру, а когда
  // закрылась очередная смена или сменился статус прогона (сам прогон обновляет RunPage).
  useEffect(() => {
    void reload(true)
  }, [s.days_done, run.status, reload])

  const cur = v?.current
  const controls = run.can_control && run.status !== 'completed' && run.status !== 'failed'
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
          {/* номер варианта (seed генератора) — в подсказке: для воспроизведения, а не для чтения */}
          <div className="subtitle" title={`Вариант событий ${s.seed}: тот же вариант повторит прогон один в один`}>
            {run.machine} · {s.name} · версия {s.version} · вариант {s.seed}
          </div>
        </div>
        <RunHead
          run={run}
          end={
            <Link className="btn btn-ghost" to="/scenarios/new">
              + Новый сценарий
            </Link>
          }
        />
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
            ) : view.error && !v ? (
              // вид прогноза не загрузился: мы не знаем, выпущен ли прогноз, — не утверждаем «ещё не выпущен»
              <>
                <h2 className="dark-title">Не удалось загрузить прогноз</h2>
                <p className="dark-muted" role="alert">
                  {view.error.message}
                </p>
                <button type="button" className="btn btn-ghost" onClick={() => void reload()}>
                  Повторить
                </button>
              </>
            ) : (
              <>
                <h2 className="dark-title">
                  {run.status === 'completed' ? 'Сценарий завершён: новых прогнозов нет' : 'Прогноз ещё не выпущен'}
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
            {view.error && v && (
              // данные есть, но последнее обновление не прошло: показываем, что картина может быть устаревшей
              <p className="dark-muted small" role="alert">
                Не удалось обновить прогноз: {view.error.message}
              </p>
            )}
            <div className="dark-muted small">
              {cur
                ? `Прогноз выпущен ${dateTime(cur.issued_at)} по ${cur.n_observations} полным сменам · расчёт: тренд по последним сменам`
                : 'Расчёт: тренд по последним полным сменам, прогноз — на одну смену вперёд'}
            </div>
          </div>

          <div className="timeline-card">
            <div className="progress big" aria-label={`День ${s.day_now} из ${s.days_total}`}>
              <span style={{ width: `${Math.min(100, run.progress * 100)}%` }} />
            </div>
            <div className="progress-scale small muted">
              <span>1 день</span>
              <span>
                закрыто смен: {s.days_done} · событий {int(run.events_delivered)} из {int(run.events_total)}
              </span>
              <span>{s.days_total} день</span>
            </div>
            {controls ? (
              <div className="controls-row">
                {run.status === 'running' ? (
                  <button type="button" className="btn btn-dark" onClick={() => cmd('pause')} disabled={busy}>
                    ❚❚ Пауза
                  </button>
                ) : (
                  <button type="button" className="btn btn-dark" onClick={() => cmd('resume')} disabled={busy}>
                    ▶ Продолжить
                  </button>
                )}
                <button type="button" className="btn btn-ghost" onClick={() => cmd('next_shift')} disabled={busy}>
                  {busy ? 'Обработка…' : 'Следующая смена →'}
                </button>
                <div className="segmented" role="radiogroup" aria-label="Скорость">
                  {run.speeds.map((x) => (
                    <button
                      type="button"
                      key={x}
                      role="radio"
                      aria-checked={run.speed === x}
                      className={run.speed === x ? 'active lime' : ''}
                      disabled={busy}
                      onClick={() => cmd('speed', x)}
                    >
                      ×{x}
                    </button>
                  ))}
                </div>
                <span className="muted small">{wallEstimate(run)}</span>
              </div>
            ) : run.can_control ? (
              <div className="controls-row">
                <button type="button" className="btn btn-primary" onClick={() => void restart()} disabled={busy}>
                  Новый прогон с теми же условиями
                </button>
              </div>
            ) : (
              <p className="muted small">
                Прогон запустил {run.owner}: управление доступно только ему, отчёт — в вашей области.
              </p>
            )}
            {err && <div className="alert alert-error">{err}</div>}
            {run.error && <div className="alert alert-error">{run.error}</div>}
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
            <span>{STOP_PROFILE_LABELS[spec.effects.stop_profile ?? 'mixed']}</span>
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
          <p className="muted small">Объяснение основано на поступивших данных, а не на заданных условиях сценария.</p>
          {lastObs && (
            <Link className="link" to={`/shifts${qs({ source: run.source.slug })}`}>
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
