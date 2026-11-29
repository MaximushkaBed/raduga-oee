/**
 * Расписание сценария для оси графиков 06 и 07. Главное правило: дата дня — местная дата завода
 * (Asia/Almaty) и не съезжает на соседний день, в каком бы поясе ни был открыт браузер.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { scheduleDays } from './scenarioSchedule'
import { makeScenarioRun } from '../../test/data/scenarios'

const run = (start_date: string, days_total: number) => makeScenarioRun({}, { start_date, days_total })

afterEach(() => {
  process.env.TZ = 'Asia/Almaty'
})

describe('scheduleDays', () => {
  it('D01…D21 по одной смене в день начиная с даты старта', () => {
    const days = scheduleDays(run('2026-11-01', 21))
    expect(days).toHaveLength(21)
    expect(days[0]).toEqual({ shift: 'D01', date: '2026-11-01' })
    expect(days[9]).toEqual({ shift: 'D10', date: '2026-11-10' })
    expect(days[20]).toEqual({ shift: 'D21', date: '2026-11-21' })
  })

  it('переход через конец месяца и года', () => {
    expect(scheduleDays(run('2026-12-30', 4)).map((d) => d.date)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ])
  })

  it('високосный февраль: 29-е есть, 1 марта — следом', () => {
    expect(scheduleDays(run('2028-02-28', 3)).map((d) => d.date)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01'])
  })

  it('сценарий без дней — пустая ось, а не ошибка', () => {
    expect(scheduleDays(run('2026-11-01', 0))).toEqual([])
  })

  it('больше 99 дней — код смены не обрезается', () => {
    expect(scheduleDays(run('2026-11-01', 100)).at(-1)!.shift).toBe('D100')
  })

  // Крайние пояса: Кирибати (+14) опережает Алматы на 9 ч, Паго-Паго (−11) отстаёт на 16 ч;
  // Лос-Анджелес — с переходом на зимнее время 1 ноября 2026, Лондон — западнее Алматы без больших сдвигов.
  it.each([
    ['UTC', 0],
    ['America/Los_Angeles', 480],
    ['Pacific/Pago_Pago', 660],
    ['Pacific/Kiritimati', -840],
    ['Europe/London', 0],
    ['Asia/Almaty', -300],
  ])('пояс браузера %s: даты те же, что по Алматы', (tz, expectedOffset) => {
    process.env.TZ = tz
    // убеждаемся, что пояс действительно переключился, иначе тест ничего бы не проверял
    expect(new Date('2026-11-10T12:00:00Z').getTimezoneOffset()).toBe(expectedOffset)
    const days = scheduleDays(run('2026-10-30', 5))
    expect(days.map((d) => d.date)).toEqual(['2026-10-30', '2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03'])
  })
})
