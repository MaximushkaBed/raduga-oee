/** Боковая панель в адресе: разбор и запись `?panel=`, незнакомое значение — панели нет. */
import { describe, expect, it } from 'vitest'
import { parsePanel, withPanel } from './panelParam'

const q = (s: string) => new URLSearchParams(s)

describe('panelParam', () => {
  it('остановка и эпизод разбираются, мусор — нет панели', () => {
    expect(parsePanel(q('panel=event:abc-1'))).toEqual({ kind: 'event', id: 'abc-1' })
    expect(parsePanel(q('panel=episode:3'))).toEqual({ kind: 'episode', index: 3 })
    for (const bad of ['', 'panel=episode:0', 'panel=episode:x', 'panel=event:', 'panel=other:1'])
      expect(parsePanel(q(bad))).toBeNull()
  })
  it('запись не трогает остальные параметры; null убирает панель', () => {
    const base = q('source=training-01&tab=cycles')
    expect(withPanel(base, { kind: 'episode', index: 2 }).toString()).toBe(
      'source=training-01&tab=cycles&panel=episode%3A2',
    )
    expect(withPanel(q('source=x&panel=event:1'), null).toString()).toBe('source=x')
  })
})
