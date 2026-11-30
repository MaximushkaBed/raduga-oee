/** Тексты сводки дня: карточки по отметкам сервера, итог без замечаний и порядок смен для сравнения. */
import { describe, expect, it } from 'vitest'
import { makeSummary, makeSummaryRow, option } from '../../test/data/summary'
import {
  attentionCard,
  hasNoResult,
  incompleteDetail,
  isBelowTarget,
  machineTally,
  noAttentionText,
  sortedOptions,
} from './view'

const totals = makeSummary().totals

describe('incompleteDetail', () => {
  it('связь — с минутами, сводка ОТК — словами, прочее — подписью кода', () => {
    const row = makeSummaryRow({
      incomplete_reasons: ['no_signal', 'quality_partial_scope', 'quality_missing'],
      no_signal_seconds: 6000,
    })
    expect(incompleteDetail(row)).toBe('Без связи 100 мин. Сводка ОТК охватывает часть смены. Нет сводки ОТК.')
    expect(incompleteDetail(makeSummaryRow({ incomplete_reasons: [] }))).toBe('Итог смены неизвестен.')
  })
})

describe('attentionCard', () => {
  const rows = makeSummary().machines
  it('недовыпуск — сколько не хватило; неполные данные — почему', () => {
    const below = attentionCard(makeSummary().attention[0], rows)
    expect(below).toMatchObject({ label: 'Ниже задания', tone: 'below', who: 'TPA-01 · S01 · Крышка 38 мм' })
    expect(below.detail).toBe('Не хватило 132 шт.')
    const inc = attentionCard(
      { kind: 'incomplete', machine: 'TPA-02', shift: 'S10', shift_id: 'shift-s10', title: 't', text: 'x' },
      rows,
    )
    expect(inc).toMatchObject({ label: 'Неполные данные', tone: 'incomplete', detail: 'Без связи 100 мин.' })
  })
  it('незнакомая отметка — текст сервера как есть', () => {
    const item = { kind: 'new_kind', machine: 'TPA-01', shift: 'S01', shift_id: 'shift-s01', title: 'Т', text: 'Х' }
    expect(attentionCard(item, rows)).toMatchObject({ tone: 'other', who: 'Т', detail: 'Х' })
  })
})

describe('noAttentionText', () => {
  it('различает «все выполнили», «все с итогом выполнили» и «итога нет ни у кого»', () => {
    expect(noAttentionText({ ...totals, shifts: 2, incomplete: 0 })).toBe('Все смены выполнили задание')
    expect(noAttentionText({ ...totals, shifts: 2, incomplete: 1 })).toBe('Все смены с итогом выполнили задание')
    expect(noAttentionText({ ...totals, shifts: 2, incomplete: 2 })).toBe('Нет смен с итогом по заданию')
  })
})

describe('sortedOptions', () => {
  it('по дате, затем по станку; исходный массив не меняется', () => {
    const input = [
      option('b', 'S04', 'TPA-02', '2026-11-02'),
      option('a', 'S03', 'TPA-01', '2026-11-02'),
      option('c', 'S01', 'TPA-01', '2026-11-01'),
    ]
    expect(sortedOptions(input).map((o) => o.shift)).toEqual(['S01', 'S03', 'S04'])
    expect(input[0].shift).toBe('S04')
  })
})

describe('machineTally', () => {
  const row = makeSummaryRow
  it('считает станки, а не смены; называет их; у станка с несколькими сменами — сколько', () => {
    const rows = [
      row({ machine: 'TPA-01', shift_id: 'a' }),
      row({ machine: 'TPA-02', shift_id: 'b' }),
      row({ machine: 'TPA-02', shift_id: 'c' }),
      row({ machine: 'TPA-03', shift_id: 'd', shortfall: 0 }),
    ]
    expect(machineTally(rows, isBelowTarget)).toEqual({ count: 2, label: 'TPA-01, TPA-02 — 2 смены' })
  })
  it('единственный станок без итога — с короткой причиной; идущая смена — «смена идёт»', () => {
    const noSignal = row({
      machine: 'TPA-02',
      complete: false,
      incomplete_reasons: ['no_signal'],
      no_signal_seconds: 6000,
    })
    expect(machineTally([row(), noSignal], hasNoResult, true)).toEqual({
      count: 1,
      label: 'TPA-02 — нет связи 100 мин',
    })
    const open = row({ machine: 'TPA-01', complete: false, open: true, incomplete_reasons: ['shift_open'] })
    expect(machineTally([open], hasNoResult, true).label).toBe('TPA-01 — смена идёт')
  })
  it('неполная смена не считается невыполнившей задание', () => {
    const incomplete = row({ complete: false, shortfall: null })
    expect(machineTally([incomplete], isBelowTarget).count).toBe(0)
  })
})
