/**
 * Прогноз работы станка — верх вкладки «Прогноз»: сколько годных ожидать в следующую смену по фактическим
 * сменам каждого станка. Данные: `GET /outlook?source=` (app/reporting/machine_outlook.py; модель — та же
 * baseline-trend-v1, что в прогонах сценариев). Все числа считает сервер, здесь — отрисовка.
 * План следующей смены — допущение сервера (`next.assumed`): он подписан, а не выдан за расписание.
 */
import { api, orgUrl, qs } from '../../shared/api'
import { date } from '../../shared/format'
import { useAsync } from '../../shared/useAsync'
import { OutlookComparison } from './OutlookComparison'
import { PageState } from '../common'

import { MachineForecastCard } from './MachineForecastCard'
import type { MachineOutlookData } from './outlookTypes'

export function MachineOutlook({ org, source }: { org: string; source: string }) {
  const { data, error, reload } = useAsync(
    () => api.get<{ source: string; machines: MachineOutlookData[] }>(orgUrl(org, `/outlook${qs({ source })}`)),
    [org, source],
  )
  const current = data?.source === source && !error ? data : null
  const machines = current?.machines ?? []
  const firstPlan = machines[0]?.next
  const sharedPlan =
    firstPlan && machines.every(({ next }) => next?.date === firstPlan.date && next.assumed === firstPlan.assumed)
      ? firstPlan
      : null
  return (
    <section className="panel" aria-labelledby="outlook-title">
      <h2 id="outlook-title">Прогноз на следующую смену</h2>
      {sharedPlan && (
        <p className="muted forecast-plan-note">
          {date(sharedPlan.date)}
          {sharedPlan.assumed && ' · План принят по последней смене'}
        </p>
      )}
      {current ? (
        machines.length ? (
          <>
            <div className="forecast-card-grid">
              {machines.map((m) => (
                <MachineForecastCard key={m.machine} machine={m} source={source} showPlanDate={!sharedPlan} />
              ))}
            </div>
            <details className="forecast-shift-details" key={source}>
              <summary>Подробный прогноз по сменам</summary>
              <OutlookComparison machines={machines} source={source} />
            </details>
          </>
        ) : (
          <p className="muted">В источнике нет смен доступных станков.</p>
        )
      ) : (
        <PageState error={error} onRetry={() => void reload()} />
      )}
    </section>
  )
}
