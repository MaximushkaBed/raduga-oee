import { describe, expect, it } from 'vitest'
import { dayNote, groupByDay } from './days'

const shift = (date: string, machine: string, fulfillment: number | null = 1.02, complete = true, open = false) => ({
  date,
  machine,
  fulfillment,
  complete,
  open,
})

describe('groupByDay', () => {
  it('собирает смены под датой и сохраняет порядок ответа', () => {
    const rows = [shift('2026-11-01', 'TPA-01'), shift('2026-11-01', 'TPA-02'), shift('2026-11-02', 'TPA-01')]
    const days = groupByDay(rows)
    expect(days.map((d) => d.date)).toEqual(['2026-11-01', '2026-11-02'])
    expect(days[0].shifts).toEqual([rows[0], rows[1]])
  })

  it('пустой список — нет дней', () => {
    expect(groupByDay([])).toEqual([])
  })
})

describe('dayNote', () => {
  it('все с итогом и выполнены', () => {
    expect(dayNote([shift('d', 'TPA-01'), shift('d', 'TPA-02')])).toBe('2 станка · все выполнены')
  })

  it('одна смена в день', () => {
    expect(dayNote([shift('d', 'TPA-01')])).toBe('1 станок · задание выполнено')
  })

  it('две ниже задания — видно сразу в заголовке дня', () => {
    expect(dayNote([shift('d', 'TPA-01', 0.91), shift('d', 'TPA-02', 0.97)])).toBe('2 станка · 2 не выполнены')
  })

  it('неполная смена — «без итога», а не «выполнено»', () => {
    expect(dayNote([shift('d', 'TPA-01', 0.96), shift('d', 'TPA-02', null, false)])).toBe(
      '2 станка · 1 не выполнена · 1 без итога',
    )
  })

  it('идущая смена', () => {
    expect(dayNote([shift('d', 'TPA-01', null, false, true)])).toBe('1 станок · 1 идёт')
  })
})
