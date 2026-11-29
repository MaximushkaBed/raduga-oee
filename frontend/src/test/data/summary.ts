/**
 * Тестовые данные экрана 16 «Сводка руководителя»: ответ `GET /overview?source&date`
 * (форма — `features/summary/types.ts`). По умолчанию — день 1 ноября 2026, два станка, одна смена
 * ниже задания, одна с неполными данными.
 */
import type { ShiftOption, Summary, SummaryRow } from '../../features/summary/types'

export function makeSummaryRow(overrides: Partial<SummaryRow> = {}): SummaryRow {
  return {
    shift_id: 'shift-s01',
    shift: 'S01',
    machine: 'TPA-01',
    product: 'Крышка 38 мм',
    complete: true,
    open: false,
    incomplete_reasons: [],
    good: 1368,
    target_good: 1500,
    fulfillment: 1368 / 1500,
    shortfall: 132,
    oee: 0.76,
    stop_seconds: 3000,
    no_signal_seconds: 0,
    stops: 2,
    pending_events: 1,
    slowdown_episodes: 4,
    slowdown_units: 40,
    ...overrides,
  }
}

export const option = (shift_id: string, shift: string, machine: string, date = '2026-11-01'): ShiftOption => ({
  shift_id,
  shift,
  machine,
  date,
  product: 'Крышка 38 мм',
})

export function makeSummary(overrides: Partial<Summary> = {}): Summary {
  return {
    context: {
      source: 'training-01',
      source_title: 'Учебный набор',
      date: '2026-11-01',
      dates: ['2026-11-01', '2026-11-02'],
    },
    totals: {
      machines: 2,
      shifts: 2,
      below_target: 1,
      incomplete: 1,
      downtime_machine_seconds: 6000,
      products: ['Крышка 38 мм', 'Корпус фильтра'],
    },
    machines: [
      makeSummaryRow(),
      makeSummaryRow({
        shift_id: 'shift-s10',
        shift: 'S10',
        machine: 'TPA-02',
        product: 'Корпус фильтра',
        complete: false,
        incomplete_reasons: ['no_signal'],
        good: 2757,
        target_good: 3000,
        fulfillment: null,
        shortfall: null,
        oee: null,
        no_signal_seconds: 6000,
        pending_events: 0,
        slowdown_units: null,
      }),
    ],
    attention: [
      {
        kind: 'below_target',
        machine: 'TPA-01',
        shift: 'S01',
        shift_id: 'shift-s01',
        title: 'TPA-01 ниже задания',
        text: 'Недовыпуск 132 шт: остановки и замедления.',
      },
    ],
    pending_events: { count: 1, first_shift_id: 'shift-s01' },
    all_shifts: [
      option('shift-s01', 'S01', 'TPA-01'),
      option('shift-s10', 'S10', 'TPA-02'),
      option('shift-s02', 'S02', 'TPA-01', '2026-11-02'),
    ],
    ...overrides,
  }
}
