/**
 * Окно ленты состояний на экране 03: остановка видна вместе с тем, что было до и после неё.
 */
import { describe, expect, it } from 'vitest'
import { at } from '../../test/fixtures'
import { stopWindow, WINDOW_AFTER_MS, WINDOW_BEFORE_MS } from './timeWindow'

describe('stopWindow', () => {
  it('40 минут до начала и 50 минут после конца остановки', () => {
    const w = stopWindow(at('09:40:00'), at('10:10:00'))
    expect(new Date(w.start).getTime()).toBe(new Date(at('09:00:00')).getTime())
    expect(new Date(w.end).getTime()).toBe(new Date(at('11:00:00')).getTime())
  })

  it('границы — ISO в UTC, их понимает лента состояний в любом поясе', () => {
    expect(stopWindow(at('09:40:00'), at('10:10:00'))).toEqual({
      start: '2026-11-01T04:00:00.000Z',
      end: '2026-11-01T06:00:00.000Z',
    })
  })

  it('окно не обрезается сменой: остановка в начале смены захватывает время до неё', () => {
    const w = stopWindow(at('08:05:00'), at('08:10:00'))
    expect(w.start).toBe(new Date(at('07:25:00')).toISOString())
  })

  it('окно через полночь переходит на следующие сутки', () => {
    const w = stopWindow(at('23:30:00'), at('23:45:00'))
    expect(w.end).toBe(new Date(at('00:35:00', '2026-11-02')).toISOString())
  })

  it('мгновенная остановка (начало = конец) — окно ровно 90 минут', () => {
    const w = stopWindow(at('12:00:00'), at('12:00:00'))
    expect(new Date(w.end).getTime() - new Date(w.start).getTime()).toBe(WINDOW_BEFORE_MS + WINDOW_AFTER_MS)
  })
})
