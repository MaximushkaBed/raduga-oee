/** Итог смены для таблиц и схемы: одно правило на экраны 02 и 16. */
import { describe, expect, it } from 'vitest'
import { hasResult, shiftTone } from './tone'

describe('shiftTone', () => {
  it('идёт, нет итога, не выполнено, выполнено — неполная смена не «плохая»', () => {
    expect(shiftTone({ complete: false, open: true, fulfillment: null })).toBe('open')
    expect(shiftTone({ complete: false, fulfillment: null })).toBe('none')
    expect(shiftTone({ complete: true, fulfillment: 0.9997 })).toBe('below')
    expect(shiftTone({ complete: true, fulfillment: 1 })).toBe('ok')
    expect([hasResult('ok'), hasResult('below'), hasResult('none'), hasResult('open')]).toEqual([
      true,
      true,
      false,
      false,
    ])
  })
})
