/**
 * Пропсы графиков из ответов API. Отдельный модуль, а не `charts.tsx`: файл с компонентами должен
 * экспортировать только компоненты, иначе Fast Refresh перезагружает страницу целиком.
 */
import type { CyclesChartProps } from './charts'
import type { Analysis } from '../../shared/types'

/** Пропсы графика циклов для целой смены из ответа `/shifts/{id}/analysis`. */
export const shiftChartProps = (a: Analysis): CyclesChartProps => ({
  start: a.context.start,
  end: a.context.end,
  cycles: a.cycles,
  ideal: a.metrics.ideal_cycle_s,
  episodes: a.episodes,
  label: `Длительность циклов смены ${a.context.shift}`,
})
