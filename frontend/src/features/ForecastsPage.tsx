/**
 * Прогноз — `/forecasts`: выпущенные прогнозы всех доступных прогонов по сценарию и их проверка.
 * Данные: `GET /forecasts`. Отдельный прогноз (экран 07) — `ForecastPage.tsx`.
 */
import { Link } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl } from '../shared/api'
import { IconArrow } from '../shared/icons'
import type { ForecastInfo, RunInfo } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { ForecastTable } from './forecast/ForecastTable'

/** `/forecasts` — прогнозы всех доступных прогонов по сценарию. */
export function ForecastsPage() {
  const { org } = useSession()
  const { data, error } = useAsync(
    () => api.get<{ data: { run: RunInfo; forecasts: ForecastInfo[] }[] }>(orgUrl(org!, '/forecasts')),
    [org],
  )
  if (error || !data)
    return (
      <Shell crumbs={['Прогноз']}>
        <PageState error={error} />
      </Shell>
    )
  return (
    <Shell crumbs={['Прогноз']}>
      <div className="page-head">
        <div>
          <h1>Прогноз</h1>
          <div className="subtitle">Выпущенные прогнозы прогонов по сценарию и их проверка по факту</div>
        </div>
        <Link className="btn btn-primary" to="/scenarios/new">
          + Новый сценарий
        </Link>
      </div>
      {data.data.length === 0 && (
        <Empty
          title="Прогнозов пока нет"
          text="Создайте сценарий и запустите прогон: после трёх полных смен начнут выпускаться прогнозы."
        />
      )}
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
            <p className="muted">Прогнозов ещё нет: мало истории.</p>
          ) : (
            <ForecastTable rows={forecasts} />
          )}
        </section>
      ))}
    </Shell>
  )
}
