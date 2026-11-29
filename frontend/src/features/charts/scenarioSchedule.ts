/** Расписание 21-дневного сценария для оси графиков прогона (экраны 06, 07). Без JSX — проверяется юнит-тестами. */
import type { RunInfo } from '../../shared/types'
import type { ChartDay } from './ForecastChart'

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
