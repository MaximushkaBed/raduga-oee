/**
 * Чистая логика экрана 01: состояние адреса, ссылки на соседние экраны и подписи. Главное правило —
 * неизвестное показывается «—», а не нулём.
 */
import { describe, expect, it } from 'vitest'
import {
  downtimeReasonsText,
  episodeSitesPhrase,
  episodeUrl,
  eventUrl,
  intervalSeconds,
  LIVE_POLL_MS,
  lossShares,
  parseEpisode,
  parseTab,
  rejectShareText,
  shortfallText,
  stateTitle,
  TABS,
  withTab,
} from './shiftView'

const NBSP = ' '

describe('адрес экрана: вкладка и эпизод', () => {
  it('вкладки в порядке показа', () => {
    expect(TABS.map(([k]) => k)).toEqual(['cycles', 'states', 'output'])
  })

  it('parseTab: по умолчанию — циклы', () => {
    expect(parseTab(new URLSearchParams())).toBe('cycles')
    expect(parseTab(new URLSearchParams('tab='))).toBe('cycles')
    expect(parseTab(new URLSearchParams('tab=output'))).toBe('output')
  })

  it('parseEpisode: номер из ?episode=, без параметра — null', () => {
    expect(parseEpisode(new URLSearchParams('episode=3'))).toBe(3)
    expect(parseEpisode(new URLSearchParams())).toBeNull()
    expect(parseEpisode(new URLSearchParams('episode='))).toBeNull()
  })

  it('withTab меняет только вкладку и не мутирует исходный адрес', () => {
    const src = new URLSearchParams('source=training-01&episode=2')
    const next = withTab(src, 'states')
    expect(next.toString()).toBe('source=training-01&episode=2&tab=states')
    expect(src.has('tab')).toBe(false)
  })

  it('запасной опрос идущей смены — каждые 2 с', () => {
    expect(LIVE_POLL_MS).toBe(2000)
  })
})

describe('ссылки на соседние экраны сохраняют источник', () => {
  it('episodeUrl ведёт на экран 04 с источником и эпизодом', () => {
    expect(episodeUrl('shift-1', 'stream-01', 2)).toBe('/shifts/shift-1/cycles?source=stream-01&episode=2')
  })

  it('eventUrl ведёт на экран 03 с источником и сменой', () => {
    expect(eventUrl('ev-1', 'training-01', 'shift-1')).toBe('/events/ev-1?source=training-01&shift=shift-1')
  })
})

describe('подписи', () => {
  it('stateTitle: NO_SIGNAL — «неизвестно», а не простой', () => {
    expect(stateTitle('NO_SIGNAL')).toBe('Нет связи (неизвестно)')
    expect(stateTitle('STOP')).toBe('Остановка')
    expect(stateTitle('RUN')).toBe('Работа')
    expect(stateTitle('BREAK')).toBe('Перерыв')
    expect(stateTitle('MAINTENANCE')).toBeUndefined()
  })

  it('intervalSeconds считает по ISO с учётом смещения', () => {
    expect(intervalSeconds('2026-11-01T09:40:00+05:00', '2026-11-01T10:10:00+05:00')).toBe(1800)
    expect(intervalSeconds('2026-11-01T04:40:00Z', '2026-11-01T10:10:00+05:00')).toBe(1800)
  })

  it('shortfallText: недовыпуск, перевыпуск, ровно по заданию, неизвестно', () => {
    expect(shortfallText(132, null)).toBe('Недовыпуск 132 шт')
    expect(shortfallText(1, 0)).toBe('Недовыпуск 1 шт')
    expect(shortfallText(0, 1250)).toBe(`Перевыпуск 1${NBSP}250 шт`)
    expect(shortfallText(0, 0)).toBe('Задание выполнено')
    expect(shortfallText(0, null)).toBe('Задание выполнено')
    expect(shortfallText(null, null)).toBe('Недовыпуск не установлен')
  })

  it('rejectShareText: доля брака от выпуска (D02: 72 из 1440 → 5%)', () => {
    expect(rejectShareText(72, 1440)).toBe('5% выпуска')
    expect(rejectShareText(0, 1440)).toBe('0% выпуска')
  })

  it('rejectShareText: неизвестный брак или выпуск — «—», а не «0%»', () => {
    expect(rejectShareText(null, 1440)).toBe('—')
    expect(rejectShareText(10, null)).toBe('—')
    expect(rejectShareText(0, 0)).toBe('—')
  })

  it.each([
    [1, '1 участке'],
    [2, '2 участках'],
    [4, 'четырёх участках'],
    [5, '5 участках'],
    [11, '11 участках'],
    [21, '21 участке'],
  ])('episodeSitesPhrase(%i) → «на %s»', (n, text) => {
    expect(episodeSitesPhrase(n)).toBe(text)
  })

  it('downtimeReasonsText: категории в порядке CATEGORY_TITLES, нулевые пропускаются, «на проверке» — в конце', () => {
    expect(downtimeReasonsText({ other: 600, failure: 1800, changeover: 0, pending: 300, total: 2700 })).toBe(
      'Поломка 30 мин, Иное 10 мин, на проверке 5 мин',
    )
  })

  it('downtimeReasonsText: без решений и без очереди — пустая строка', () => {
    expect(downtimeReasonsText({})).toBe('')
    expect(downtimeReasonsText({ pending: 0 })).toBe('')
  })

  it('lossShares: доли сегментов полосы потерь', () => {
    expect(
      lossShares({ max_units: 1800, stops_units: 200, slowdown_units: 160, scrap_units: 40, total_units: 400 }),
    ).toEqual({
      stops: '50%',
      slowdown: '40%',
      scrap: '10%',
    })
  })

  it('lossShares: без потерь — нулевые сегменты, а не NaN%', () => {
    expect(lossShares({ max_units: 1800, stops_units: 0, slowdown_units: 0, scrap_units: 0, total_units: 0 })).toEqual({
      stops: '0%',
      slowdown: '0%',
      scrap: '0%',
    })
  })
})
