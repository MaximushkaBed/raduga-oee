/**
 * Прогноз — `/forecasts`: сразу показывает прогноз последнего прогона по сценарию, без настроек.
 * Создание сценариев — во вкладке «Сценарии»; здесь только результат: блок последнего (или идущего)
 * прогона с графиком и счётчиками проверки, ниже — выпущенные прогнозы всех прогонов.
 * Данные: `GET /forecasts` (прогоны новые сверху) и `GET /runs/{id}/forecast-view` для верхнего блока.
 * Отдельный прогноз (экран 07) — `ForecastPage.tsx`.
 */
import { Link } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl } from '../shared/api'
import { IconArrow } from '../shared/icons'
import type { ForecastInfo, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'
import { ForecastTable } from './forecast/ForecastTable'
import { LatestRunForecast } from './forecast/LatestRunForecast'

type RunForecasts = { run: RunInfo; forecasts: ForecastInfo[] }

/**
 * Какой прогон показать вверху: идущий (его прогноз меняется на глазах), иначе самый новый с прогнозами,
 * иначе просто самый новый. Список с сервера уже отсортирован от новых к старым.
 */
function featuredRun(rows: RunForecasts[]): RunInfo | null {
  const running = rows.find((x) => x.run.status === 'running')
  const withForecasts = rows.find((x) => x.forecasts.length > 0)
  return (running ?? withForecasts ?? rows[0])?.run ?? null
}

/** `/forecasts` — прогноз последнего прогона и прогнозы всех доступных прогонов по сценарию. */
export function ForecastsPage() {
  const { org } = useSession()
  const { data, error, reload } = useAsync(() => api.get<{ data: RunForecasts[] }>(orgUrl(org!, '/forecasts')), [org])
  if (error && !data)
    return (
      <Shell crumbs={['Прогноз']}>
        <PageState error={error} />
      </Shell>
    )
  if (!data)
    return (
      <Shell crumbs={['Прогноз']}>
        <PageState error={null} />
      </Shell>
    )
  const featured = featuredRun(data.data)
  return (
    <Shell crumbs={['Прогноз']}>
      <div className="page-head">
        <div>
          <h1>Прогноз</h1>
          <div className="subtitle">Сколько годных ожидается в следующую смену и сбылся ли прогноз</div>
        </div>
      </div>
      {data.data.length === 0 && (
        <div className="state-box">
          <h2>Прогноз появится, когда сценарий отработает три смены</h2>
          <p className="muted">
            Прогноз строится по сменам прогона сценария: после трёх полных смен система сама прогнозирует следующую и
            проверяет прогноз по факту.
          </p>
          <Link className="btn btn-primary" to="/scenarios">
            Перейти к сценариям
          </Link>
        </div>
      )}
      {featured && <LatestRunForecast key={featured.id} org={org!} run={featured} onRunChanged={() => reload(true)} />}
      {data.data.map(({ run, forecasts }) => (
        <section className="panel" key={run.id}>
          <div className="panel-head">
            <h2>
              {run.scenario?.name} · {run.source.title}
            </h2>
            <Link className="link" to={`/scenarios/runs/${run.id}`}>
              К симуляции <IconArrow />
            </Link>
          </div>
          {forecasts.length === 0 ? (
            <p className="muted">Прогноз появится после трёх полных смен прогона.</p>
          ) : (
            <ForecastTable rows={forecasts} />
          )}
        </section>
      ))}
    </Shell>
  )
}
