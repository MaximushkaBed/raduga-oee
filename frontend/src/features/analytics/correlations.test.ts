/** Правила показа матрицы: формат коэффициента, подсказка ячейки и выбор сильных связей. */
import { describe, expect, it } from 'vitest'
import { cellTitle, formatR, strongPairs, type CorrelationCell, type CorrelationReport } from './correlations'

const cell = (r: number | null, extra: Partial<CorrelationCell> = {}): CorrelationCell => ({
  r,
  n: 9,
  reason: r === null ? 'too_few_shifts' : null,
  definitional: false,
  ...extra,
})
const M = [
  { key: 'oee', title: 'OEE', unit: 'доля' },
  { key: 'availability', title: 'Доступность', unit: 'доля' },
  { key: 'stop_minutes', title: 'Простой', unit: 'мин' },
]

describe('formatR', () => {
  it('два знака, запятая и настоящий минус; ноль без знака; null — прочерк', () => {
    expect(formatR(0.823)).toBe('0,82')
    expect(formatR(-0.41)).toBe('−0,41')
    expect(formatR(-0.001)).toBe('0,00')
    expect(formatR(1)).toBe('1,00')
    expect(formatR(null)).toBe('—')
  })
})

describe('cellTitle', () => {
  it('коэффициент с числом смен; пара по формуле подписана; пустая — с причиной', () => {
    expect(cellTitle(M[0], M[2], cell(-0.92), 5)).toBe('OEE × Простой: r = −0,92 по 9 сменам.')
    expect(cellTitle(M[0], M[1], cell(0.92, { definitional: true }), 5)).toMatch(/Связаны формулой расчёта/)
    expect(cellTitle(M[0], M[1], cell(null, { n: 3 }), 5)).toBe('OEE × Доступность: Мало смен: 3 из нужных 5')
    expect(cellTitle(M[0], M[1], cell(null, { reason: 'constant' }), 5)).toMatch(/не менялся/)
  })
})

describe('strongPairs', () => {
  it('только |r| ≥ 0,7 вне диагонали и вне формул, пара один раз, сильнейшие первыми', () => {
    const report = {
      metrics: M,
      cells: [
        [cell(1), cell(0.95, { definitional: true }), cell(-0.75)],
        [cell(0.95, { definitional: true }), cell(1), cell(-0.9)],
        [cell(-0.75), cell(-0.9), cell(1)],
      ],
    } as unknown as CorrelationReport
    expect(strongPairs(report).map((p) => `${p.a.key}-${p.b.key}`)).toEqual([
      'availability-stop_minutes',
      'oee-stop_minutes',
    ])
  })
})
