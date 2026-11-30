import { describe, expect, it } from 'vitest'
import { byMachine, heatMax, heatStrength, paretoHeadline, type DashboardCause } from './dashboard'

const cause = (over: Partial<DashboardCause>): DashboardCause => ({
  category: 'failure',
  title: 'Поломка',
  origin: 'master',
  seconds: 600,
  events: 1,
  shift_ids: ['s1'],
  share: 0.41,
  cumulative_share: 0.41,
  ...over,
})

describe('paretoHeadline', () => {
  it('вывод, а не название графика: главная причина и её доля', () => {
    expect(paretoHeadline([cause({})])).toBe('Больше всего простоя — поломка: 41%')
  })
  it('предложение ИИ подписано, чтобы не читалось как решение мастера', () => {
    expect(paretoHeadline([cause({ origin: 'ai', title: 'Переналадка' })])).toBe(
      'Больше всего простоя — переналадка (по предложению ИИ): 41%',
    )
  })
  it('впереди неразобранное — вывод о том, что причина не установлена', () => {
    expect(paretoHeadline([cause({ origin: 'unreviewed', category: 'unreviewed', share: 1 })])).toBe(
      'У 100% простоя причина ещё не установлена',
    )
  })
  it('нет остановок', () => {
    expect(paretoHeadline([])).toBe('Остановок нет')
  })
})

describe('тепловая карта', () => {
  it('общий масштаб по самой тяжёлой ячейке, минута простоя отличима от пустой', () => {
    const max = heatMax([{ stop_by_hour: [0, 1200, 60] }, { stop_by_hour: [2400, 0, 0] }])
    expect(max).toBe(2400)
    expect(heatStrength(2400, max)).toBe(1)
    expect(heatStrength(1200, max)).toBe(0.5)
    expect(heatStrength(60, max)).toBe(0.12)
    expect(heatStrength(0, max)).toBe(0)
    expect(heatStrength(10, 0)).toBe(0)
  })
  it('строки по станкам, внутри станка порядок сервера сохраняется', () => {
    const rows = [
      { machine: 'TPA-01', shift: 'S01' },
      { machine: 'TPA-02', shift: 'S02' },
      { machine: 'TPA-01', shift: 'S03' },
    ]
    expect(byMachine(rows).map((r) => r.shift)).toEqual(['S01', 'S03', 'S02'])
  })
})
