/**
 * Чистая логика сравнения смен на экране 16: пара по умолчанию и адрес.
 * Числа — с сервера; здесь только форматирование, неизвестное — «—», а не 0.
 */
import { describe, expect, it } from 'vitest'
import { canCompare, defaultComparePair, shiftOptionLabel, withComparePair, withDay } from './compare'
import { makeSummary, option } from '../../test/data/summary'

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
