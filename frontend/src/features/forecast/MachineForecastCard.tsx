/**
 * GET /outlook возвращает forecast.predicted_good по линейному тренду годных изделий за полные
 * сопоставимые смены. Выпуск годных в каждой смене равен produced − rejected из quality_summaries.
 * Отклонение plan_delta_good — прогноз минус задание последней закрытой смены (shifts.target_good).
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { date, fulfillmentPercent, int } from '../../shared/format'
import type { MachineOutlookData } from './outlookTypes'
import '../../styles/screens/machine-forecast-card.css'

type Forecast = NonNullable<MachineOutlookData['forecast']>

/** Включаем план за пределами интервала в масштаб оси, сохраняя границы самого прогноза. */
function ForecastRange({ forecast, target }: { forecast: Forecast; target: number }) {
  const { range_low: low, range_high: high, predicted_good: point } = forecast
  const start = target > 0 ? Math.min(low, target) : low
  const end = Math.max(high, target)
  const externalPlan = start < low || end > high
  const position = (value: number) => (start === end ? '50%' : `${((value - start) / (end - start)) * 100}%`)
  return (
    <div className="forecast-interval">
      <div className="forecast-range-title">
        Диапазон прогноза, шт.
        {externalPlan && (
          <strong>
            {' '}
            · {int(low)}–{int(high)}
          </strong>
        )}
      </div>
      <div className="forecast-range-plot" aria-hidden="true">
        <span
          className="forecast-range-band"
          style={{ left: position(low), right: `calc(100% - ${position(high)})` }}
        />
        {target > 0 && <i className="forecast-range-plan" style={{ left: position(target) }} />}
        <i className="forecast-range-point" style={{ left: position(point) }} />
      </div>
      <div className="forecast-range-values">
        <span>{int(start)}</span>
        <span className="sr-only"> — </span>
        <span>{int(end)}</span>
      </div>
      <div className="forecast-range-key">
        <span>
          <i className="forecast-key-point" />
          Прогноз
        </span>
        {target > 0 && (
          <span>
            <i className="forecast-key-plan" />
            План
          </span>
        )}
      </div>
    </div>
  )
}

/** Знак серверного отклонения определяет подпись и цвет, включая точное совпадение с заданием. */
function PlanDifference({ delta }: { delta: number }) {
  if (!delta) return <strong className="forecast-difference">По плану</strong>
  const below = delta < 0
  return (
    <strong className={`forecast-difference ${below ? 'below' : 'above'}`}>
      <span aria-hidden="true">{below ? '↓' : '↑'} </span>На {int(Math.abs(delta))} шт. {below ? 'ниже' : 'выше'} плана
    </strong>
  )
}

export function MachineForecastCard({
  machine,
  source,
  showPlanDate,
}: {
  machine: MachineOutlookData
  source: string
  showPlanDate: boolean
}) {
  const { forecast, next } = machine
  return (
    <article className="machine-forecast-card" aria-label={`Прогноз ${machine.machine}`}>
      <header>
        <h3>{machine.machine}</h3>
        <span>{machine.product}</span>
      </header>
      {showPlanDate && next && (
        <p className="forecast-card-meta">
          {date(next.date)}
          {next.assumed && ' · План принят по последней смене'}
        </p>
      )}
      {forecast && next ? (
        <>
          <div className="forecast-card-result">
            <span>Ожидаемый выпуск годных</span>
            <strong className="forecast-card-output">
              {int(forecast.predicted_good)} <small>шт.</small>
            </strong>
            {forecast.plan_delta_good != null && <PlanDifference delta={forecast.plan_delta_good} />}
            <span className="forecast-card-meta">
              {next.target_good > 0
                ? `План ${int(next.target_good)} шт. · ${fulfillmentPercent(forecast.fulfillment)}`
                : 'План 0 шт. · сравнение недоступно'}
            </span>
          </div>
          <ForecastRange forecast={forecast} target={next.target_good} />
        </>
      ) : (
        <p className="forecast-card-empty">{machine.reason ?? 'Для прогноза недостаточно данных.'}</p>
      )}
      <footer>
        {forecast && <span>Полных смен в расчёте: {int(forecast.n_observations)}</span>}
        <Link className="link" to={`/machines/${encodeURIComponent(machine.machine)}${qs({ source })}`}>
          История станка <span aria-hidden="true">→</span>
        </Link>
      </footer>
    </article>
  )
}
