/**
 * Экран 07 «Прогноз» — `/forecasts/:forecastId`. Данные: `GET /forecasts/{id}` (прогноз, прогон и вид
 * прогноза прогона). Список всех прогнозов `/forecasts` — `ForecastsPage.tsx`.
 *
 * Правила экрана:
 * - выпущенный прогноз не меняется после поступления фактов; проверка — отдельная запись;
 * - целевая смена с неполными данными — «Проверка отложена», а не ошибка, посчитанная по нулю;
 * - «Исходные наблюдения» открывают список смен с отсечкой `until` = момент выпуска прогноза.
 */
import { Link, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl } from '../shared/api'
import { date, dateTime, int } from '../shared/format'
import { IconBack } from '../shared/icons'
import type { ForecastInfo, ForecastView, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'
import { ForecastChart, ForecastLegend, scheduleDays } from './charts'
import { RunHead } from './emulator/RunHead'
import { ForecastCheck } from './forecast/ForecastCheck'
import { ForecastTable } from './forecast/ForecastTable'

/** `/forecasts/:forecastId` — экран 07: выпущенный прогноз, его проверка и все прогнозы прогона. */
export function ForecastPage() {
  const { forecastId } = useParams()
  const { org } = useSession()
  const { data, error } = useAsync(
    () =>
      api.get<{ forecast: ForecastInfo; run: RunInfo; view: ForecastView }>(orgUrl(org!, `/forecasts/${forecastId}`)),
    [org, forecastId],
  )
  if (error || !data)
    return (
      <Shell crumbs={['Прогноз']}>
        <PageState error={error} />
      </Shell>
    )
  const { forecast: f, run: r, view: v } = data
  // прогнозы бывают только у прогонов по сценарию, поэтому scenario здесь всегда есть
  const s = r.scenario!

  return (
    <Shell
      crumbs={[
        <Link key="f" to="/forecasts">
          Прогноз
        </Link>,
        f.target_shift,
      ]}
    >
      <div className="page-head">
        <div>
          <h1>Прогноз</h1>
          <div className="subtitle">
            {s.name} · {r.machine}
          </div>
        </div>
        <RunHead
          run={r}
          start={
            <Link className="link" to={`/scenarios/runs/${r.id}`}>
              <IconBack /> К симуляции
            </Link>
          }
        />
      </div>

      <section className="kpis fc-kpis">
        <div className="kpi">
          <span className="kpi-label">Прогноз выпущен</span>
          <b className="kpi-value mid">{dateTime(f.issued_at)}</b>
          <span className="kpi-sub">отсечка входов — тот же момент</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Смена</span>
          <b className="kpi-value mid">{date(f.target_start)}</b>
          <span className="kpi-sub">
            {f.target_shift}, задание {int(f.target_good)}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Прогноз выпуска</span>
          <b className="kpi-value">{int(f.predicted_good)} шт</b>
          <span className="kpi-sub">годных</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Диапазон</span>
          <b className="kpi-value mid">
            {int(f.range_low)}–{int(f.range_high)} шт
          </b>
          <span className="kpi-sub">по разбросу истории</span>
        </div>
      </section>

      <section className="scen-run">
        <div>
          <div className="dark-panel">
            <h2 className="dark-title small-title">Прогноз и факт по сменам</h2>
            <ForecastChart days={scheduleDays(r)} view={v} target={f.target_good} highlight={f.id} />
            <ForecastLegend />
          </div>
          <section className="panel">
            <h2>Прогнозы по сменам</h2>
            <p className="muted small">
              Каждая строка — отдельный сохранённый прогноз на одну смену вперёд, выпущенный в конце предыдущей смены.
            </p>
            <ForecastTable rows={v.forecasts} selected={f.id} />
          </section>
        </div>
        <ForecastCheck forecast={f} run={r} view={v} />
      </section>
    </Shell>
  )
}
