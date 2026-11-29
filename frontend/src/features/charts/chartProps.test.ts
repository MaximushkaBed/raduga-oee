import { describe, expect, it } from 'vitest'
import { shiftChartProps } from './chartProps'
import { makeAnalysis, makeMetrics } from '../../test/fixtures'

describe('shiftChartProps', () => {
  it('берёт окно, циклы, идеал и эпизоды из ответа /analysis', () => {
    const a = makeAnalysis({ metrics: makeMetrics({ ideal_cycle_s: 24 }) })
    expect(shiftChartProps(a)).toEqual({
      start: a.context.start,
      end: a.context.end,
      cycles: a.cycles,
      ideal: 24,
      episodes: a.episodes,
      label: 'Длительность циклов смены S01',
    })
  })
})
