/**
 * Блок «последний прогон» вверху `/forecasts`: график «прогноз против факта» и счётчики проверки.
 * Чтобы вкладка «Прогноз» отвечала на вопрос сразу, без захода в симуляцию. Данные — тот же
 * `GET /runs/{id}/forecast-view`, что у экрана 06 (ScenarioRunView), и тот же график.
 * Счётчики «проверено / в диапазоне / ожидают» — поле `summary` ответа (сервер считает их по таблице
 * forecast_evaluations); фронтенд их только показывает.
 */
import { Link } from 'react-router-dom'
import { api, orgUrl } from '../../shared/api'
import { dateTime, int } from '../../shared/format'
import { IconArrow } from '../../shared/icons'
import type { ForecastView, RunInfo } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { useLiveUpdates } from '../../shared/useLiveUpdates'
import { ForecastChart, ForecastLegend, scheduleDays } from '../charts'
import { ErrorBox } from '../common'
import { SCENARIO_RUN_STATUS } from '../emulator/labels'

/** Запасной опрос, если поток SSE недоступен: смена на ×5000 идёт ~6 с, чаще перечитывать незачем. */
const POLL_MS = 3000

/** Плашка статуса прогона в общем стиле `.tone-pill`: идёт — нейтрально, завершён — «ок», сбой — внимание. */
const STATUS_TONE: Record<RunInfo['status'], string> = {
  running: 'open',
  paused: 'open',
  completed: 'ok',
  failed: 'below',
}

/**
 * Последний (или идущий) прогон по сценарию с его прогнозами.
 * @param onRunChanged перечитать список прогонов — в нём статус и число закрытых смен этого прогона
 */
export function LatestRunForecast({ org, run, onRunChanged }: { org: string; run: RunInfo; onRunChanged: () => void }) {
  const view = useAsync(() => api.get<ForecastView>(orgUrl(org, `/runs/${run.id}/forecast-view`)), [org, run.id])
  const reload = view.reload
  // прогноз выпускается при закрытии смены — его приносит уведомление `run.changed` о движении часов прогона
  useLiveUpdates(org, { run_id: run.id }, run.status === 'running', POLL_MS, () =>
    Promise.all([reload(true), onRunChanged()]),
  )
  const v = view.data
  const s = run.scenario
  const cur = v?.current ?? null

  return (
    <section className="panel fc-latest" aria-labelledby="fc-latest-title">
      <div className="panel-head">
        <div>
          <h2 id="fc-latest-title">{s?.name ?? run.source.title}</h2>
          <span className="muted small">
            {run.machine}
            {s && ` · день ${s.day_now} из ${s.days_total} · закрыто смен: ${s.days_done}`}
          </span>{' '}
          <span className={`tone-pill ${STATUS_TONE[run.status]}`}>{SCENARIO_RUN_STATUS[run.status]}</span>
        </div>
        <Link className="link" to={`/scenarios/runs/${run.id}`}>
          К симуляции <IconArrow />
        </Link>
      </div>

      {view.error && !v && <ErrorBox error={view.error} onRetry={() => void reload()} />}
      {v && (
        <>
          <div className="kpis">
            <div className="kpi">
              <span className="kpi-label">{cur ? `Прогноз на ${cur.target_shift}` : 'Прогноз'}</span>
              <span className="kpi-value">{cur ? `${int(cur.predicted_good)} шт` : '—'}</span>
              <span className="kpi-sub">
                {cur
                  ? `диапазон ${int(cur.range_low)}–${int(cur.range_high)} шт, задание ${int(cur.target_good)}`
                  : run.status === 'completed'
                    ? 'сценарий завершён, новых прогнозов нет'
                    : run.status === 'failed'
                      ? 'прогон завершился ошибкой'
                      : 'Прогноз появится после трёх полных смен прогона'}
              </span>
            </div>
            <div className="kpi">
              <span className="kpi-label">Проверено</span>
              <span className="kpi-value">{int(v.summary.evaluated)}</span>
              <span className="kpi-sub">из {int(v.summary.issued)} выпущенных</span>
            </div>
            <div className="kpi">
              <span className="kpi-label">В диапазоне</span>
              <span className="kpi-value">{int(v.summary.in_range)}</span>
              <span className="kpi-sub">факт попал в диапазон прогноза</span>
            </div>
            <div className="kpi">
              <span className="kpi-label">Ожидают</span>
              <span className="kpi-value">{int(v.summary.pending)}</span>
              <span className="kpi-sub">
                {v.summary.deferred > 0
                  ? `ещё ${int(v.summary.deferred)} отложено: данные неполные`
                  : v.summary.pending > 0
                    ? 'смена ещё не закрыта'
                    : v.summary.issued > 0
                      ? 'все выпущенные прогнозы проверены'
                      : 'прогнозов пока нет'}
              </span>
            </div>
          </div>
          <div className="dark-panel">
            <div className="dark-sub">Годных изделий / смену</div>
            {s && (
              <ForecastChart
                days={scheduleDays(run)}
                view={v}
                target={s.spec.baseline.target_good}
                highlight={cur?.id}
              />
            )}
            <ForecastLegend />
            <div className="dark-muted small">
              {cur
                ? `Прогноз выпущен ${dateTime(cur.issued_at)} по ${cur.n_observations} полным сменам · расчёт: тренд по последним сменам`
                : 'Расчёт: тренд по последним полным сменам, прогноз — на одну смену вперёд'}
            </div>
          </div>
          {view.error && (
            <p className="muted small" role="alert">
              Не удалось обновить прогноз: {view.error.message}
            </p>
          )}
        </>
      )}
    </section>
  )
}
