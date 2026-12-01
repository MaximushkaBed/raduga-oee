/** Ход подготовленного прогона: условия, история до отсечки, выпущенный прогноз и проверка по факту. */
import { dateTime, int } from '../../shared/format'

export interface ForecastExample {
  step: number
  conditions: { machine: string; days: number; seed: number; target_good: number; description: string }
  history: { shift: string; good: number; end: string }[]
  forecast: {
    target_shift: string
    target_start: string
    cutoff: string
    predicted_good: number
    range_low: number
    range_high: number
    model_version: string
    input_shifts: string[]
  } | null
  evaluation: { actual_good: number; abs_error: number; in_range: boolean; evaluated_at: string } | null
}

/** Количество и единицы показываем вместе, в том числе для экранного чтения пар «показатель — значение». */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  )
}

export function ForecastExampleStep({ example }: { example: ForecastExample }) {
  const { step, conditions, history, forecast, evaluation } = example
  if (step === 1)
    return (
      <>
        <h1>Условия прогона</h1>
        <p>{conditions.description}</p>
        <dl className="tour-facts">
          <Fact label="Станок" value={conditions.machine} />
          <Fact label="Дней" value={int(conditions.days)} />
          <Fact label="Задание на смену" value={`${int(conditions.target_good)} шт.`} />
        </dl>
      </>
    )
  if (step === 2)
    return (
      <>
        <h1>Ход смен</h1>
        <p className="subtitle">Станок {conditions.machine} · выпуск годных изделий к концу каждой смены</p>
        <table className="table" aria-label="Завершённые смены подготовленного прогона">
          <thead>
            <tr>
              <th scope="col">Смена</th>
              <th scope="col">Завершена</th>
              <th scope="col">Годные, шт.</th>
            </tr>
          </thead>
          <tbody>
            {history.map((row) => (
              <tr key={row.shift}>
                <th scope="row">{row.shift}</th>
                <td>{dateTime(row.end)}</td>
                <td>{int(row.good)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </>
    )
  if (!forecast) return <p className="muted">Прогноз пока недоступен.</p>
  if (step === 3)
    return (
      <>
        <h1>Прогноз на смену {forecast.target_shift}</h1>
        <p className="subtitle">
          Выпущен {dateTime(forecast.cutoff)} · начало целевой смены {dateTime(forecast.target_start)}
        </p>
        {/* Точка и диапазон пришли из forecast-example: сервер применяет модель прогноза к сменам до cutoff. */}
        <dl className="tour-facts">
          <Fact label="Прогноз годных" value={`${int(forecast.predicted_good)} шт.`} />
          <Fact label="Диапазон прогноза" value={`${int(forecast.range_low)}–${int(forecast.range_high)} шт.`} />
          <Fact label="Задание" value={`${int(conditions.target_good)} шт.`} />
        </dl>
        <p>Смены в расчёте: {forecast.input_shifts.join(', ')}.</p>
      </>
    )
  if (!evaluation) return <p className="muted">Факт целевой смены пока недоступен.</p>
  return (
    <>
      <h1>Проверка по факту</h1>
      <p className="subtitle">
        Смена {forecast.target_shift} · проверено {dateTime(evaluation.evaluated_at)}
      </p>
      {/* Поля evaluation — серверная проверка сохранённой точки и диапазона по итоговому выпуску целевой смены. */}
      <dl className="tour-facts">
        <Fact label="Фактический выпуск" value={`${int(evaluation.actual_good)} шт.`} />
        <Fact label="Прогноз годных" value={`${int(forecast.predicted_good)} шт.`} />
        <Fact label="Абсолютная ошибка" value={`${int(evaluation.abs_error)} шт.`} />
      </dl>
      <p>
        Фактический выпуск {evaluation.in_range ? 'вошёл' : 'не вошёл'} в диапазон {int(forecast.range_low)}–
        {int(forecast.range_high)} шт.
      </p>
    </>
  )
}
