/**
 * Строки списка смен (`GET /shifts`, тип `ShiftSummary`) по мотивам учебного набора: смена S01 —
 * полная, S03 — с интервалом без связи (годные только по зарегистрированной части, выполнение и OEE
 * неизвестны и приходят `null`).
 */
import type { ShiftSummary } from '../../shared/types'
import { at } from '../fixtures'

export function makeShift(overrides: Partial<ShiftSummary> = {}): ShiftSummary {
  return {
    id: 'shift-s01',
    external_id: 'S01',
    machine: 'TPA-01',
    product: 'Крышка 38 мм',
    source: 'training-01',
    start: at('08:00:00'),
    end: at('16:00:00'),
    date: '2026-11-01',
    complete: true,
    incomplete_reasons: [],
    good: 1368,
    target_good: 1500,
    fulfillment: 0.912,
    oee: 0.76,
    no_signal_seconds: 0,
    pending_events: 0,
    ...overrides,
  }
}

/** Неполная смена: 50 минут без связи, показатели неизвестны. */
export const incompleteShift = (overrides: Partial<ShiftSummary> = {}) =>
  makeShift({
    id: 'shift-s03',
    external_id: 'S03',
    machine: 'TPA-02',
    date: '2026-11-02',
    start: at('08:00:00', '2026-11-02'),
    end: at('16:00:00', '2026-11-02'),
    complete: false,
    incomplete_reasons: ['no_signal'],
    good: 1102,
    fulfillment: null,
    oee: null,
    no_signal_seconds: 3000,
    pending_events: 2,
    ...overrides,
  })
