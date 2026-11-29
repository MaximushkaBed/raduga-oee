/** Строки таблицы сравнения смен: форматирование серверных чисел, неизвестное — «—», а не 0. */
import { describe, expect, it } from 'vitest'
import { COMPARE_ROWS } from './rows'
import { makeAnalysis, makeMetrics } from '../../test/fixtures'
import type { Analysis } from '../../shared/types'

const NBSP = ' '

/** Значение строки таблицы сравнения по её подписи. */
function cell(label: string, a: Analysis): string {
  const row = COMPARE_ROWS.find(([l]) => l === label)
  if (!row) throw new Error(`нет строки «${label}»`)
  return row[1](a)
}

describe('COMPARE_ROWS', () => {
  const s01 = makeAnalysis()

  it('полная смена S01 (D02, D03): время, выпуск, составляющие OEE', () => {
    expect(cell('Дата', s01)).toBe('1 ноября 2026 г.')
    expect(cell('Изделие', s01)).toBe('Крышка 38 мм')
    expect(cell('Идеальный цикл × гнёзда', s01)).toBe('30 с × 2 = 15 с/шт')
    expect(cell('Данные', s01)).toBe('Полные')
    expect(cell('Плановое время', s01)).toBe('450 мин')
    expect(cell('Работа', s01)).toBe('400 мин')
    expect(cell('Простой', s01)).toBe('50 мин')
    expect(cell('Нет связи', s01)).toBe('0 мин')
    expect(cell('Произведено, шт', s01)).toBe(`1${NBSP}440`)
    expect(cell('Брак, шт', s01)).toBe('72')
    expect(cell('Годные / задание', s01)).toBe(`1${NBSP}368 / 1${NBSP}500`)
    expect(cell('Выполнение задания', s01)).toBe('91,2%')
    expect(cell('Доступность A', s01)).toBe('88,9%')
    expect(cell('Производительность P', s01)).toBe('90,0%')
    expect(cell('Качество Q', s01)).toBe('95,0%')
    expect(cell('OEE', s01)).toBe('76,0%')
    expect(cell('Остановок', s01)).toBe('0')
    expect(cell('Эпизодов замедления', s01)).toBe('1')
  })

  it('неполная смена (D08): неизвестные показатели — «—», а не 0', () => {
    const s10 = makeAnalysis({
      metrics: makeMetrics({
        complete: false,
        coverage: 0.7777777,
        fulfillment: null,
        oee: null,
        performance: null,
        quality: null,
        rejected: null,
        good: 2757,
        losses: null,
      }),
    })
    expect(cell('Данные', s10)).toBe('Частичные, покрытие 77,8%')
    expect(cell('Выполнение задания', s10)).toBe('—')
    expect(cell('OEE', s10)).toBe('—')
    expect(cell('Производительность P', s10)).toBe('—')
    expect(cell('Брак, шт', s10)).toBe('—')
    expect(cell('Потеря темпа от замедлений, шт', s10)).toBe('—')
    expect(cell('Годные / задание', s10)).toBe(`2${NBSP}757 / 1${NBSP}500`)
  })

  it('идущая смена подписана «Смена идёт»', () => {
    const live = makeAnalysis({ metrics: makeMetrics({ complete: false, open: true }) })
    expect(cell('Данные', live)).toBe('Смена идёт')
  })

  it('потеря темпа берётся из losses сервера', () => {
    const a = makeAnalysis({
      metrics: makeMetrics({
        losses: { max_units: 1800, stops_units: 200, slowdown_units: 160, scrap_units: 72, total_units: 432 },
      }),
    })
    expect(cell('Потеря темпа от замедлений, шт', a)).toBe('160')
  })

  it('у каждой строки уникальная подпись', () => {
    const labels = COMPARE_ROWS.map(([l]) => l)
    expect(new Set(labels).size).toBe(labels.length)
  })
})
