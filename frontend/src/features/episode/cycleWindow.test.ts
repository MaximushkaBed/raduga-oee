/**
 * Правила окна графика экрана 04: границы в пределах смены, сбор ленты циклов по курсору,
 * эпизоды на графике и подпись под ним.
 */
import { describe, expect, it, vi } from 'vitest'
import { at, cycleRun } from '../../test/fixtures'
import { makeEpisodeDetail } from '../../test/data/episode'
import {
  chartEpisodes,
  loadWindowCycles,
  parseWindow,
  windowBounds,
  windowCaption,
  windowParam,
  type WindowEpisode,
} from './cycleWindow'

const iso = (s: string) => new Date(s).toISOString()
const d = makeEpisodeDetail() // эпизод 08:43:30–09:23:30, смена 08:00–16:00
const NOW = new Date(at('20:00:00')).getTime()

const ep = (index: number, start: string, end: string): WindowEpisode => ({
  ...d.episode,
  index,
  start: at(start),
  end: at(end),
})

describe('parseWindow / windowParam', () => {
  it('знакомые значения сохраняются, остальное — окно по умолчанию; оно в адрес не пишется', () => {
    expect(['30', '60', 'shift'].map(parseWindow)).toEqual(['30', '60', 'shift'])
    expect([null, '', '15', 'all'].map(parseWindow)).toEqual(['10', '10', '10', '10'])
    expect(windowParam('10')).toBeNull()
    expect(windowParam('shift')).toBe('shift')
  })
})

describe('windowBounds', () => {
  it('±10 мин — ровно окно из карточки эпизода', () => {
    expect(windowBounds(d, '10', NOW)).toBe(d.window)
  })
  it('±30 мин и ±1 ч — от эпизода; начало не раньше начала смены', () => {
    expect(windowBounds(d, '30', NOW)).toEqual({ start: iso(at('08:13:30')), end: iso(at('09:53:30')) })
    expect(windowBounds(d, '60', NOW)).toEqual({ start: iso(at('08:00:00')), end: iso(at('10:23:30')) })
  })
  it('вся смена; у идущей смены конец — текущий момент', () => {
    expect(windowBounds(d, 'shift', NOW)).toEqual({ start: iso(at('08:00:00')), end: iso(at('16:00:00')) })
    const running = new Date(at('09:40:00')).getTime()
    expect(windowBounds(d, 'shift', running).end).toBe(iso(at('09:40:00')))
    expect(windowBounds(d, '60', running).end).toBe(iso(at('09:40:00')))
  })
})

describe('loadWindowCycles', () => {
  it('идёт по курсору до next_cursor = null и склеивает страницы по порядку', async () => {
    const pages = [
      { data: cycleRun(1, at('08:00:30'), 2, 30), next_cursor: 2 },
      { data: cycleRun(3, at('08:01:30'), 1, 30), next_cursor: null },
    ]
    const fetchPage = vi.fn((cursor: number | null) => Promise.resolve(pages[cursor === null ? 0 : 1]))
    const r = await loadWindowCycles(fetchPage)
    expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([null, 2])
    expect(r.cycles.map((c) => c.no)).toEqual([1, 2, 3])
    expect(r.truncated).toBe(false)
  })
  it('предел страниц — останавливается и помечает, что окно показано не целиком', async () => {
    let n = 0
    const r = await loadWindowCycles(
      () => Promise.resolve({ data: cycleRun(++n, at('08:00:30'), 1, 30), next_cursor: n }),
      3,
    )
    expect(r.cycles).toHaveLength(3)
    expect(r.truncated).toBe(true)
  })
})

describe('chartEpisodes', () => {
  const bounds = { start: at('08:00:00'), end: at('10:00:00') }
  it('текущий — всегда, даже без списка', () => {
    expect(chartEpisodes(d.episode, null, bounds).map((e) => e.index)).toEqual([1])
  })
  it('из списка — только пересекающие показанное окно, по времени, без повтора текущего', () => {
    const list = [ep(3, '09:50:00', '10:10:00'), ep(1, '08:43:30', '09:23:30'), ep(4, '12:00:00', '12:20:00')]
    expect(chartEpisodes(d.episode, list, bounds).map((e) => e.index)).toEqual([1, 3])
  })
})

describe('windowCaption', () => {
  it('окно, соседние замедления и усечение', () => {
    expect(windowCaption('10', 0, false, 75)).toBe('Показан эпизод и по 10 минут до и после него.')
    expect(windowCaption('60', 0, false, 75)).toBe('Показан эпизод и по часу до и после него.')
    expect(windowCaption('shift', 3, false, 900)).toBe(
      'Показана вся смена. Других замедлений в окне: 3 — нажмите полосу на графике, чтобы открыть.',
    )
    expect(windowCaption('shift', 0, true, 20000)).toMatch(/Показаны первые 20\s000 циклов окна\.$/)
  })
})
