/**
 * Данные экрана 07 «Прогноз» и списка `/forecasts`: проверки прогноза по факту и ответ
 * `GET /forecasts/{id}`. Пример — из `spec/docs/screens_and_copy.md`: прогноз на 15.11 выпущен 14.11 в 16:00,
 * 1 330 шт (диапазон 1 240–1 420), факт 1 298, ошибка 32, «В диапазоне».
 */
import type { ForecastEval, ForecastInfo, ForecastView, RunInfo } from '../../shared/types'
import { at, makeForecast, makeForecastView } from '../fixtures'
import { makeScenarioRun } from './scenarios'

/** Проверка по факту полной целевой смены. */
export function evaluated(actual_good: number, predicted: number, in_range: boolean): ForecastEval {
  return {
    status: 'evaluated',
    actual_good,
    abs_error: Math.abs(actual_good - predicted),
    in_range,
    reason: null,
    evaluated_at: at('16:00:00', '2026-11-15'),
  }
}

/** Целевая смена с неполными данными: сравнивать не с чем, проверка отложена. */
export function deferred(): ForecastEval {
  return {
    status: 'deferred',
    actual_good: null,
    abs_error: null,
    in_range: null,
    reason: 'Нет сводки брака',
    evaluated_at: at('16:00:00', '2026-11-15'),
  }
}

/** Прогноз на смену `D{day}` сценария, выпущенный в конце предыдущего дня. */
export function forecastFor(day: number, overrides: Partial<ForecastInfo> = {}): ForecastInfo {
  const dd = String(day).padStart(2, '0')
  const prev = String(day - 1).padStart(2, '0')
  return makeForecast({
    id: `fc-${dd}`,
    run_id: 'run-s',
    issued_at: at('16:00:00', `2026-11-${prev}`),
    cutoff: at('16:00:00', `2026-11-${prev}`),
    target_shift: `D${dd}`,
    target_start: at('08:00:00', `2026-11-${dd}`),
    target_end: at('16:00:00', `2026-11-${dd}`),
    predicted_good: 1330,
    range_low: 1240,
    range_high: 1420,
    basis: {
      method: 'Linear_Trend',
      inputs: ['D12', 'D13', 'D14'],
      slope_per_shift: -10,
      residual_sd: 40,
      excluded_incomplete: [],
    },
    ...overrides,
  })
}

/** Ответ `GET /forecasts/{id}`: прогноз, прогон и вид прогноза прогона. */
export function makeForecastDetail(
  forecast: ForecastInfo,
  view: Partial<ForecastView> = {},
  run: RunInfo = makeScenarioRun({ status: 'paused' }, { day_now: 15, days_done: 14 }),
) {
  return { forecast, run, view: makeForecastView({ forecasts: [forecast], ...view }) }
}
