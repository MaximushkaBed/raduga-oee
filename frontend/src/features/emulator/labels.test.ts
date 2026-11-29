/**
 * Подписи раздела «Сценарии»: только отображение, но с правилами ТЗ — неизвестное состояние станка
 * не выдаётся за простой, отсутствующие счётчики не ломают ленту, `null` в сверке — «—», а не 0.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_SPEED, SCENARIO_SPEED, SHIFT_SECONDS, START_SPEEDS } from './constants'
import {
  COMPARE_ROWS,
  feedCounts,
  isRunFinished,
  lastCycleHint,
  machineStateLabel,
  RUN_STATUS,
  runTemplateTitle,
  SCENARIO_RUN_STATUS,
  scenarioConditions,
  speedHint,
} from './labels'
import { makeEffects, makeRun, makeScenarioRun } from '../../test/data/scenarios'
import type { LiveMetrics } from '../../shared/types'

/** Пробелы-разделители тысяч ru-RU — неразрывные; сравниваем с обычными. */
const plain = (s: string) => s.replace(/\s/g, ' ')

const live = (overrides: Partial<LiveMetrics> = {}): LiveMetrics => ({
  as_of: '2026-11-01T10:00:00+05:00',
  planned_elapsed_seconds: 7200,
  unrecorded_seconds: 0,
  produced_cycles: 480,
  availability: 0.9,
  performance: 0.85,
  pace_units_per_hour: 240,
  current_state: 'RUN',
  current_state_since: '2026-11-01T09:40:00+05:00',
  progress: 0.25,
  ...overrides,
})

describe('constants', () => {
  it('скорость по умолчанию и скорость сценария есть среди кнопок запуска', () => {
    expect(START_SPEEDS).toContain(DEFAULT_SPEED)
    expect(START_SPEEDS).toContain(SCENARIO_SPEED)
  })

  it('×5000 проходит восьмичасовую смену примерно за 6 с, как обещает подсказка', () => {
    expect(SHIFT_SECONDS / SCENARIO_SPEED).toBeCloseTo(5.76)
    expect(speedHint(SCENARIO_SPEED)).toBe('смена ≈ 6 с')
  })
})

describe('speedHint', () => {
  it.each([
    [1, 'смена ≈ 8 ч'],
    [60, 'смена ≈ 8 мин'],
    [600, 'смена ≈ 48 с'],
    [5000, 'смена ≈ 6 с'],
  ])('×%i → «%s»', (speed, text) => {
    expect(speedHint(speed)).toBe(text)
  })

  it('границы единиц: ровно час — в часах, ровно минута — в минутах', () => {
    expect(speedHint(8)).toBe('смена ≈ 1 ч')
    expect(speedHint(480)).toBe('смена ≈ 1 мин')
    expect(speedHint(481)).toBe('смена ≈ 60 с')
  })

  it('длительность смены можно передать явно', () => {
    expect(speedHint(10, 600)).toBe('смена ≈ 1 мин')
  })
})

describe('isRunFinished', () => {
  it('завершён или упал — управлять уже нечем; пауза — ещё можно продолжить', () => {
    expect(isRunFinished('completed')).toBe(true)
    expect(isRunFinished('failed')).toBe(true)
    expect(isRunFinished('running')).toBe(false)
    expect(isRunFinished('paused')).toBe(false)
  })

  it('у каждого статуса есть подпись; ошибка не выдаётся за завершение', () => {
    expect(RUN_STATUS).toEqual({ running: 'Идёт', paused: 'Пауза', completed: 'Смена завершена', failed: 'Ошибка' })
  })

  it('у прогона по сценарию завершается сценарий, остальные подписи — как у смены', () => {
    expect(SCENARIO_RUN_STATUS).toEqual({ ...RUN_STATUS, completed: 'Сценарий завершён' })
  })
})

describe('runTemplateTitle', () => {
  it('воспроизведение — смена-шаблон и станок', () => {
    expect(runTemplateTitle(makeRun())).toBe('S01 · TPA-01')
  })

  it('сценарий — название сценария и станок', () => {
    expect(runTemplateTitle(makeScenarioRun({ machine: 'TPA-02' }, { name: 'Перебои сырья' }))).toBe(
      'Перебои сырья · TPA-02',
    )
  })
})

describe('scenarioConditions', () => {
  it('все эффекты включены', () => {
    expect(scenarioConditions(makeEffects())).toBe('цикл до ×1.3, перебои сырья, пропуски связи, брак 5%')
  })

  it('выключенные эффекты не перечисляются, брак — всегда, даже нулевой', () => {
    expect(
      scenarioConditions(
        makeEffects({ cycle_multiplier_end: 1, raw_material_delays: false, signal_gaps: false, reject_rate: 0 }),
      ),
    ).toBe('брак 0%')
  })

  it('брак округляется до целого процента', () => {
    expect(scenarioConditions(makeEffects({ cycle_multiplier_end: 1, signal_gaps: false, reject_rate: 0.126 }))).toBe(
      'перебои сырья, брак 13%',
    )
  })
})

describe('machineStateLabel', () => {
  it('идущая смена — текущее состояние станка', () => {
    expect(machineStateLabel(live({ current_state: 'STOP' }), 'running')).toBe('Остановка')
    expect(machineStateLabel(live({ current_state: 'NO_SIGNAL' }), 'running')).toBe('Нет связи')
  })

  it('после завершения — «Смена закрыта»', () => {
    expect(machineStateLabel(null, 'completed')).toBe('Смена закрыта')
  })

  it('состояние неизвестно — «—», а не «простой»', () => {
    expect(machineStateLabel(null, 'running')).toBe('—')
    expect(machineStateLabel(undefined, 'paused')).toBe('—')
    expect(machineStateLabel(live({ current_state: null }), 'running')).toBe('—')
    // упавший прогон не изображается как закрытая смена
    expect(machineStateLabel(null, 'failed')).toBe('—')
  })
})

describe('lastCycleHint', () => {
  it('последний пришедший цикл', () => {
    expect(lastCycleHint({ no: 240, end: '2026-11-01T09:59:30+05:00', duration_s: 31.5, produced: 2 })).toBe(
      'последний цикл №240 · 31.5 с',
    )
  })

  it('циклов ещё нет — так и сказано', () => {
    expect(lastCycleHint(null)).toBe('циклов ещё нет')
    expect(lastCycleHint(undefined)).toBe('циклов ещё нет')
  })
})

describe('feedCounts', () => {
  it('счётчики с разделителем тысяч', () => {
    expect(plain(feedCounts({ cycles: 1234, state_changes: 6, messages: 3, notes: 1 }))).toBe(
      'циклов 1 234 · состояний 6 · сообщений 3 · записей мастера 1',
    )
  })

  it('нет счётчиков — лента ещё пуста, нули, а не «—» и не NaN', () => {
    expect(feedCounts(undefined)).toBe('циклов 0 · состояний 0 · сообщений 0 · записей мастера 0')
    expect(feedCounts({ cycles: 5 })).toBe('циклов 5 · состояний 0 · сообщений 0 · записей мастера 0')
  })
})

describe('COMPARE_ROWS', () => {
  const fmt = (key: string) => COMPARE_ROWS.find(([k]) => k === key)![2]

  it('строки сверки — ключевые итоги смены в порядке таблицы', () => {
    expect(COMPARE_ROWS.map(([k]) => k)).toEqual([
      'produced',
      'rejected',
      'good',
      'shortfall',
      'run_seconds',
      'stop_seconds',
      'availability',
      'performance',
      'quality',
      'oee',
    ])
  })

  it('штуки — целые, время — минуты, доли — проценты с одним знаком', () => {
    expect(plain(fmt('good')(1368))).toBe('1 368')
    expect(fmt('stop_seconds')(3000)).toBe('50 мин')
    expect(fmt('oee')(0.76)).toBe('76,0%')
  })

  it('неизвестное значение — «—» в любой строке, а не 0', () => {
    for (const [, , f] of COMPARE_ROWS) expect(f(null)).toBe('—')
  })
})
