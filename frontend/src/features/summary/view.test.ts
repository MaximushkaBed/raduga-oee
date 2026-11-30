/** Правила сводки дня: состояние станка на схеме, итог в станках, причины и порядок смен для сравнения. */
import { describe, expect, it } from 'vitest'
import { makeSummary, makeSummaryRow, option } from '../../test/data/summary'
import {
  extraAttention,
  hasNoResult,
  incompleteDetail,
  isBelowTarget,
  machineState,
  machineTally,
  sortedOptions,
  timelineSegments,
} from './view'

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

describe('machineState', () => {
  const row = makeSummaryRow
  it('цвет и статус по правилу сервера; причина — одной строкой', () => {
    expect(machineState(row())).toEqual({ tone: 'below', status: 'Не выполнил задание', reason: 'Не хватило 132 шт.' })
    expect(machineState(row({ shortfall: 0, good: 1500 })).tone).toBe('ok')
    expect(machineState(row({ shortfall: 0, good: 1500 })).reason.replace(/\s/g, ' ')).toBe('Годных 1 500 из 1 500')
    const none = row({ complete: false, shortfall: null, incomplete_reasons: ['no_signal'], no_signal_seconds: 6000 })
    expect(machineState(none)).toEqual({ tone: 'none', status: 'Нет итога', reason: 'Без связи 100 мин.' })
    expect(machineState(row({ open: true, complete: false }))).toMatchObject({ tone: 'open', status: 'Смена идёт' })
  })
})

describe('extraAttention', () => {
  it('известные виды показаны цветом на схеме, незнакомые остаются текстом', () => {
    const items = makeSummary().attention
    const extra = {
      kind: 'maintenance_due',
      machine: 'TPA-01',
      shift: 'S01',
      shift_id: 'shift-s01',
      title: 'Т',
      text: 'Х',
    }
    expect(extraAttention([...items, extra])).toEqual([extra])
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

describe('timelineSegments', () => {
  const start = '2026-11-06T03:00:00.000Z'
  const end = '2026-11-06T11:00:00.000Z'
  it('доли от длины смены по времени; пустые и без границ — ничего', () => {
    const parts = [
      { state: 'RUN', start, end: '2026-11-06T05:00:00.000Z' },
      { state: 'STOP', start: '2026-11-06T05:00:00.000Z', end: '2026-11-06T05:00:00.000Z' },
      { state: 'NO_SIGNAL', start: '2026-11-06T07:00:00.000Z', end },
    ]
    expect(timelineSegments(parts, start, end).map((s) => [s.state, s.from, s.to])).toEqual([
      ['RUN', 0, 0.25],
      ['NO_SIGNAL', 0.5, 1],
    ])
    expect(timelineSegments(undefined, start, end)).toEqual([])
    expect(timelineSegments(parts, undefined, end)).toEqual([])
  })
})
