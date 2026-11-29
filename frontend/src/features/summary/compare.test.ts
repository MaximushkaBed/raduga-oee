/**
 * Чистая логика сравнения смен на экране 16: пара по умолчанию, адрес, строки таблицы.
 * Числа — с сервера; здесь только форматирование, неизвестное — «—», а не 0.
 */
import { describe, expect, it } from 'vitest'
import { canCompare, COMPARE_ROWS, defaultComparePair, shiftOptionLabel, withComparePair, withDay } from './compare'
import { makeSummary, option } from '../../test/data/summary'
import { makeAnalysis, makeMetrics } from '../../test/fixtures'
import type { Analysis } from '../../shared/types'

const NBSP = ' '

/** Значение строки таблицы сравнения по её подписи. */
function cell(label: string, a: Analysis): string {
  const row = COMPARE_ROWS.find(([l]) => l === label)
  if (!row) throw new Error(`нет строки «${label}»`)
  return row[1](a)
}

describe('defaultComparePair', () => {
  it('пара из ?a=&b= важнее выбора по умолчанию — «назад» со смены возвращает сравнение', () => {
    expect(defaultComparePair(makeSummary(), 'x', 'y')).toEqual(['x', 'y'])
  })

  it('без параметров — первые две смены дня', () => {
    expect(defaultComparePair(makeSummary(), null, null)).toEqual(['shift-s01', 'shift-s10'])
  })

  it('одна смена в дне — вторая берётся из всех доступных', () => {
    const o = makeSummary({ machines: [makeSummary().machines[0]] })
    expect(defaultComparePair(o, null, null)).toEqual(['shift-s01', 'shift-s10'])
  })

  it('смен нет вовсе — пустые строки, сравнивать нечего', () => {
    const o = makeSummary({ machines: [], all_shifts: [] })
    expect(defaultComparePair(o, null, null)).toEqual(['', ''])
  })

  it('задан только ?a= — вторая по умолчанию', () => {
    expect(defaultComparePair(makeSummary(), 'shift-s02', null)).toEqual(['shift-s02', 'shift-s10'])
  })
})

describe('выбор и адрес', () => {
  it('shiftOptionLabel: «станок · смена · дата»', () => {
    expect(shiftOptionLabel(option('id', 'S01', 'TPA-01', '2026-11-01'))).toBe('TPA-01 · S01 · 1 ноября 2026 г.')
  })

  it('canCompare: обе смены выбраны и они разные', () => {
    expect(canCompare('a', 'b')).toBe(true)
    expect(canCompare('a', 'a')).toBe(false)
    expect(canCompare('', 'b')).toBe(false)
    expect(canCompare('a', '')).toBe(false)
  })

  it('withComparePair сохраняет пару и остальные параметры, исходный адрес не меняется', () => {
    const src = new URLSearchParams('source=training-01&date=2026-11-01')
    expect(withComparePair(src, 's1', 's2').toString()).toBe('source=training-01&date=2026-11-01&a=s1&b=s2')
    expect(src.has('a')).toBe(false)
  })

  it('withDay: новый день сбрасывает выбор a/b — у другого дня другие смены', () => {
    const src = new URLSearchParams('source=training-01&date=2026-11-01&a=s1&b=s2')
    const next = withDay(src, '2026-11-02')
    expect(next.get('date')).toBe('2026-11-02')
    expect(next.has('a')).toBe(false)
    expect(next.has('b')).toBe(false)
    expect(next.get('source')).toBe('training-01')
    expect(src.get('a')).toBe('s1')
  })
})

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
