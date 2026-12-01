/** Изменение к первой смене: цвет по смыслу показателя, неизвестное и штуки разных изделий — без разницы. */
import { describe, expect, it } from 'vitest'
import { compareDelta, DELTA_ROWS } from './delta'
import { COMPARE_ROWS } from './rows'
import { makeAnalysis, makeMetrics } from '../../test/fixtures'
import { int } from '../../shared/format'

const base = makeAnalysis()
const other = (metrics: Parameters<typeof makeMetrics>[0], product = base.context.product) =>
  makeAnalysis({ context: { ...base.context, product }, metrics: makeMetrics(metrics) })

describe('compareDelta', () => {
  it('рост OEE — в процентных пунктах из показанных округлённых значений, к лучшему', () => {
    // 76,0% → 79,8%: «79,8% (▲ 3,8 п.п.)»
    expect(compareDelta('OEE', base, other({ oee: 0.798 }))).toEqual({
      arrow: '▲',
      text: '3,8 п.п.',
      tone: 'good',
      spoken: 'больше на',
    })
    // 76,04% и 76,0% показаны одинаково — и разница по видимым значениям нулевая, а не «▲ 0,0 п.п.»
    expect(compareDelta('OEE', base, other({ oee: 0.7604 }))?.arrow).toBe('=')
    expect(compareDelta('Доступность A', base, other({ availability: 0.8 }))).toMatchObject({
      arrow: '▼',
      tone: 'bad',
    })
  })

  it('рост простоя и брака — к худшему, снижение — к лучшему; минуты и штуки', () => {
    expect(compareDelta('Простой', base, other({ stop_seconds: 3300 }))).toMatchObject({
      arrow: '▲',
      text: '5 мин',
      tone: 'bad',
    })
    expect(compareDelta('Простой', base, other({ stop_seconds: 2700 }))).toMatchObject({
      arrow: '▼',
      text: '5 мин',
      tone: 'good',
    })
    expect(compareDelta('Брак, шт', base, other({ rejected: 80 }))).toMatchObject({ text: '8 шт', tone: 'bad' })
    expect(compareDelta('Годные / задание', base, other({ good: 2568 }))).toMatchObject({
      arrow: '▲',
      text: `${int(1200)} шт`,
      tone: 'good',
    })
  })

  it('число эпизодов — без единицы, снижение к лучшему', () => {
    const none = makeAnalysis({ episodes: [] })
    expect(compareDelta('Эпизодов замедления', base, none)).toMatchObject({ arrow: '▼', text: '1', tone: 'good' })
  })

  it('без изменения — «=», нейтрально', () => {
    expect(compareDelta('OEE', base, other({ oee: 0.7601 }))).toEqual({
      arrow: '=',
      text: '',
      tone: 'same',
      spoken: 'без изменений',
    })
  })

  it('неизвестное значение у любой из смен — разницы нет («—» не равно 0)', () => {
    expect(compareDelta('OEE', base, other({ oee: null }))).toBeNull()
    expect(compareDelta('OEE', other({ oee: null }), base)).toBeNull()
    expect(compareDelta('Потеря темпа от замедлений, шт', base, other({}))).toBeNull()
  })

  it('разные изделия: штуки не сравниваются, доли и минуты — сравниваются', () => {
    const corpus = other({ produced: 2836, oee: 0.8, stop_seconds: 2280 }, 'Корпус фильтра')
    expect(compareDelta('Произведено, шт', base, corpus)).toBeNull()
    expect(compareDelta('Годные / задание', base, corpus)).toBeNull()
    expect(compareDelta('OEE', base, corpus)).toMatchObject({ arrow: '▲', tone: 'good' })
    expect(compareDelta('Простой', base, corpus)).toMatchObject({ text: '12 мин', tone: 'good' })
  })

  it('нейтральные строки не получают разницы', () => {
    for (const label of ['Дата', 'Изделие', 'Идеальный цикл × гнёзда', 'Данные', 'Плановое время', 'Работа']) {
      expect(compareDelta(label, base, other({ planned_seconds: 1, run_seconds: 1 }))).toBeNull()
    }
  })

  it('каждая оцениваемая строка существует в таблице сравнения', () => {
    const labels = COMPARE_ROWS.map(([l]) => l)
    for (const label of Object.keys(DELTA_ROWS)) expect(labels).toContain(label)
  })
})
