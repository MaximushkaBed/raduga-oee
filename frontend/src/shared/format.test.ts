/**
 * Форматирование чисел и времени (ADR-0012): ru-RU, пояс завода Asia/Almaty, неизвестное — «—», а не 0.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  CATEGORIES,
  CATEGORY_TITLES,
  STATE_TITLES,
  date,
  dateTime,
  int,
  minutes,
  ms,
  pct,
  range,
  time,
  timeSec,
} from './format'

/** Неразрывный пробел — разделитель тысяч в ru-RU: число не переносится по строкам. */
const NBSP = ' '
const DASH = '—'

describe('правило «неизвестное ≠ 0»', () => {
  it.each([
    ['int', int],
    ['pct', pct],
    ['minutes', minutes],
  ] as const)('%s: null и undefined показываются прочерком', (_name, fn) => {
    expect(fn(null)).toBe(DASH)
    expect(fn(undefined)).toBe(DASH)
  })

  it('достоверный ноль показывается нулём, а не прочерком', () => {
    expect(int(0)).toBe('0')
    expect(pct(0)).toBe('0%')
    expect(minutes(0)).toBe('0 мин')
  })

  it('неизвестное и ноль дают разный текст (D13: неопределённые P/Q ≠ нулевой OEE)', () => {
    expect(pct(null)).not.toBe(pct(0))
    expect(int(null)).not.toBe(int(0))
    expect(minutes(null)).not.toBe(minutes(0))
  })
})

describe('int', () => {
  it('разделяет тысячи неразрывным пробелом', () => {
    expect(int(1368)).toBe(`1${NBSP}368`)
    expect(int(1234567)).toBe(`1${NBSP}234${NBSP}567`)
    expect(int(999)).toBe('999')
  })

  it('округляет до целого', () => {
    expect(int(1234.6)).toBe(`1${NBSP}235`)
    expect(int(2.4)).toBe('2')
  })

  it('отрицательные числа сохраняют знак', () => {
    expect(int(-132)).toBe('-132')
  })
})

describe('pct', () => {
  it('целые проценты — без дробной части (D03: OEE 0,76 → «76%»)', () => {
    expect(pct(0.76)).toBe('76%')
    expect(pct(0.9)).toBe('90%')
    expect(pct(1)).toBe('100%')
  })

  it('дробные — с одной цифрой после запятой', () => {
    expect(pct(0.912)).toBe('91,2%')
    expect(pct(0.7777777)).toBe('77,8%')
    expect(pct(0.84444)).toBe('84,4%')
  })

  it('почти целое в режиме auto округляется до целого (D11: 3649 из 3650 → «100%»)', () => {
    expect(pct(3649 / 3650)).toBe('100%')
  })

  it('digits = 1 всегда даёт одну цифру после запятой', () => {
    expect(pct(0.76, 1)).toBe('76,0%')
    expect(pct(3649 / 3650, 1)).toBe('100,0%')
    expect(pct(0, 1)).toBe('0,0%')
  })

  it('значения больше 100% не обрезаются', () => {
    expect(pct(1.2)).toBe('120%')
  })
})

describe('minutes', () => {
  it('секунды → минуты с округлением (D02: простой 3000 с → «50 мин»)', () => {
    expect(minutes(3000)).toBe('50 мин')
    expect(minutes(27000)).toBe('450 мин')
    expect(minutes(89)).toBe('1 мин')
    expect(minutes(29)).toBe('0 мин')
  })

  it('большие длительности — с разделителем тысяч', () => {
    expect(minutes(60_000 * 60)).toBe(`60${NBSP}000 мин`)
  })
})

describe('даты и время — в поясе завода Asia/Almaty (UTC+05:00)', () => {
  const originalTz = process.env.TZ

  afterEach(() => {
    process.env.TZ = originalTz
  })

  it('пояс тестов зафиксирован в конфиге', () => {
    expect(process.env.TZ).toBe('Asia/Almaty')
    // в Алматы UTC+5 без летнего времени: смещение одинаково зимой и летом
    expect(new Date(2026, 0, 15).getTimezoneOffset()).toBe(-300)
    expect(new Date(2026, 6, 15).getTimezoneOffset()).toBe(-300)
  })

  it('time: часы и минуты по местному времени', () => {
    expect(time('2026-11-01T03:40:00Z')).toBe('08:40')
    expect(time('2026-11-01T08:40:00+05:00')).toBe('08:40')
  })

  it('timeSec: с секундами (время завершения цикла, D09)', () => {
    expect(timeSec('2026-11-01T03:40:05Z')).toBe('08:40:05')
  })

  it('date: полная дата по-русски', () => {
    expect(date('2026-11-01T03:40:00Z')).toBe('1 ноября 2026 г.')
  })

  it('date: момент после 19:00 UTC — это уже следующий день в Алматы', () => {
    expect(date('2026-11-01T20:30:00Z')).toBe('2 ноября 2026 г.')
  })

  it('date: голая дата YYYY-MM-DD трактуется как местный день, а не полночь UTC', () => {
    expect(date('2026-11-01')).toBe('1 ноября 2026 г.')
  })

  it('dateTime: день, короткий месяц и время', () => {
    expect(dateTime('2026-11-01T03:40:00Z')).toBe('1 нояб., 08:40')
  })

  it('range: интервал через короткое тире (D04: остановка 09:40–10:10)', () => {
    expect(range('2026-11-01T09:40:00+05:00', '2026-11-01T10:10:00+05:00')).toBe('09:40–10:10')
  })

  it('ms: ISO → миллисекунды эпохи с учётом смещения', () => {
    expect(ms('2026-11-01T08:00:00+05:00')).toBe(Date.UTC(2026, 10, 1, 3, 0, 0))
    expect(ms('2026-11-01T08:00:00+05:00')).toBe(ms('2026-11-01T03:00:00Z'))
  })

  it.each(['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC'])(
    'не зависит от пояса браузера проверяющего (%s)',
    (tz) => {
      process.env.TZ = tz
      // пояс процесса действительно сменился — иначе проверка ничего бы не доказывала
      expect(new Date(2026, 0, 15).getTimezoneOffset()).not.toBe(-300)
      expect(date('2026-11-01')).toBe('1 ноября 2026 г.')
      expect(time('2026-11-01T03:40:00Z')).toBe('08:40')
      expect(dateTime('2026-11-01T20:30:00Z')).toBe('2 нояб., 01:30')
    },
  )
})

describe('справочники подписей', () => {
  it('NO_SIGNAL подписан как «Нет связи», а не как простой', () => {
    expect(STATE_TITLES.NO_SIGNAL).toBe('Нет связи')
    expect(STATE_TITLES.NO_SIGNAL).not.toBe(STATE_TITLES.STOP)
    expect(Object.keys(STATE_TITLES).sort()).toEqual(['BREAK', 'NO_SIGNAL', 'RUN', 'STOP'])
  })

  it('у каждой категории причины есть подпись, порядок кнопок задан CATEGORIES', () => {
    expect([...CATEGORIES]).toEqual(['failure', 'changeover', 'material_wait', 'other'])
    for (const c of CATEGORIES) expect(CATEGORY_TITLES[c]).toBeTruthy()
    expect(Object.keys(CATEGORY_TITLES).sort()).toEqual([...CATEGORIES].sort())
  })
})
