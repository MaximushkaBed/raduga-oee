import { describe, expect, it } from 'vitest'
import type { ShiftSummary } from '../../shared/types'
import { nextPending } from './ShiftSwitcher'

const s = (id: string, pending: number) => ({ id, pending_events: pending }) as ShiftSummary

describe('nextPending', () => {
  const shifts = [s('a', 2), s('b', 0), s('c', 1), s('d', 0)]
  it('ближайшая после текущей, где остались остановки на проверке', () => {
    expect(nextPending(shifts, 'a')?.id).toBe('c')
  })
  it('после последней — с начала списка, текущая не предлагается', () => {
    expect(nextPending(shifts, 'c')?.id).toBe('a')
    expect(nextPending([s('a', 2)], 'a')).toBeNull()
  })
  it('без текущей смены — первая с остановками на проверке', () => {
    expect(nextPending(shifts, null)?.id).toBe('a')
  })
})
