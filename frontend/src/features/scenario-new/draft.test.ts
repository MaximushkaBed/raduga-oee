/**
 * Правила экрана 05 без JSX: начальные значения формы, тела запросов черновика, признак несохранённых
 * правок, seed и доступность кнопок. Проверку условий делает сервер — здесь только то, что решает интерфейс.
 */
import { describe, expect, it } from 'vitest'
import {
  buildDraftCreate,
  buildDraftPatch,
  canFormScenario,
  canLaunch,
  cycleGrowthHint,
  DEFAULT_DAYS,
  DEFAULT_DESCRIPTION,
  DEFAULT_NAME,
  DURATION_OPTIONS,
  daysLabel,
  editsFromDraft,
  FALLBACK_MACHINE,
  fieldTitle,
  initialFormValues,
  isDraftDirty,
  parseSeed,
  rejectRateHint,
  sanitizeSeed,
} from './draft'
import { makeBaseline, makeDraft, withEffects } from '../../test/data/scenarios'

describe('initialFormValues', () => {
  it('без параметров адреса — значения по умолчанию и первый станок пользователя', () => {
    expect(initialFormValues(new URLSearchParams(), ['TPA-02', 'TPA-01'])).toEqual({
      name: DEFAULT_NAME,
      machine: 'TPA-02',
      days: DEFAULT_DAYS,
      description: DEFAULT_DESCRIPTION,
    })
  })

  it('переход с экрана 11 предзаполняет станок, название и описание из адреса', () => {
    const v = initialFormValues(
      new URLSearchParams({ machine: 'TPA-02', name: 'Без замедлений', description: 'Как S01' }),
      ['TPA-01'],
    )
    // станок из адреса берётся, даже если его нет в списке: право всё равно проверит сервер
    expect(v).toMatchObject({ machine: 'TPA-02', name: 'Без замедлений', description: 'Как S01' })
    expect(v.days).toBe(21)
  })

  it('без станков с правом создания — запасной станок, чтобы форма не была пустой', () => {
    expect(initialFormValues(new URLSearchParams(), []).machine).toBe(FALLBACK_MACHINE)
  })

  it('пустая строка в адресе — осознанное значение, а не «нет параметра»', () => {
    expect(initialFormValues(new URLSearchParams('name='), []).name).toBe('')
  })
})

describe('buildDraftCreate', () => {
  it('тело POST /scenario-drafts: поля контракта и один дневной график', () => {
    expect(buildDraftCreate({ name: 'N', machine: 'TPA-02', days: 14, description: 'D' })).toEqual({
      name: 'N',
      machine_id: 'TPA-02',
      duration_days: 14,
      schedule: 'day',
      description: 'D',
    })
  })
})

describe('canFormScenario', () => {
  const b = makeBaseline()

  it('можно, когда станок выбран, норматив есть и другой запрос не идёт', () => {
    expect(canFormScenario(false, 'TPA-01', b)).toBe(true)
  })

  it('нельзя во время запроса — повторное нажатие не создаёт второй черновик', () => {
    expect(canFormScenario(true, 'TPA-01', b)).toBe(false)
  })

  it('нельзя без станка', () => {
    expect(canFormScenario(false, '', b)).toBe(false)
  })

  it('нельзя без норматива: базовые параметры наследуются, а не вводятся', () => {
    expect(canFormScenario(false, 'TPA-01', null)).toBe(false)
    expect(canFormScenario(false, 'TPA-01', makeBaseline({ ideal_cycle_s: null }))).toBe(false)
  })
})

describe('daysLabel', () => {
  it('склонение для вариантов длительности', () => {
    expect(DURATION_OPTIONS.map(daysLabel)).toEqual(['7 дней', '14 дней', '21 день', '28 дней'])
  })
})

describe('editsFromDraft / isDraftDirty', () => {
  const d = makeDraft()

  it('правки, взятые из черновика, — не «грязные»', () => {
    const e = editsFromDraft(d)
    expect(e).toEqual({ effects: d.spec.effects, target: 1500, description: d.description })
    expect(isDraftDirty(d, e)).toBe(false)
  })

  it('копия эффектов с теми же значениями — не правка (сравнение по значению, а не по ссылке)', () => {
    expect(isDraftDirty(d, { ...editsFromDraft(d), effects: { ...d.spec.effects } })).toBe(false)
  })

  it.each([
    ['рост цикла', { cycle_multiplier_end: 1.5 }],
    ['доля брака', { reject_rate: 0.08 }],
    ['задержки сырья', { raw_material_delays: false }],
    ['пропуски связи', { signal_gaps: false }],
  ])('правка условия «%s» делает черновик несохранённым', (_, patch) => {
    const e = editsFromDraft(d)
    expect(isDraftDirty(d, { ...e, effects: { ...e.effects, ...patch } })).toBe(true)
  })

  it('правка задания и описания делает черновик несохранённым', () => {
    expect(isDraftDirty(d, { ...editsFromDraft(d), target: 1400 })).toBe(true)
    expect(isDraftDirty(d, { ...editsFromDraft(d), description: d.description + ' ' })).toBe(true)
  })

  it('ответ сервера с теми же значениями снимает признак несохранённых правок', () => {
    const e = { ...editsFromDraft(d), effects: { ...d.spec.effects, reject_rate: 0.08 } }
    expect(isDraftDirty(withEffects(d, { reject_rate: 0.08 }), e)).toBe(false)
  })
})

describe('buildDraftPatch', () => {
  it('отправляет ревизию, которую видел пользователь, а не следующую', () => {
    const d = makeDraft({ revision: 7 })
    const e = { effects: { ...d.spec.effects, reject_rate: 0.1 }, target: 1400, description: 'новое' }
    expect(buildDraftPatch(d, e)).toEqual({
      expected_revision: 7,
      effects: e.effects,
      baseline: { target_good: 1400 },
      description: 'новое',
    })
  })

  it('из норматива уходит только задание: цикл и гнёзда наследуются и не правятся', () => {
    const patch = buildDraftPatch(makeDraft(), editsFromDraft(makeDraft()))
    expect(Object.keys(patch.baseline)).toEqual(['target_good'])
  })
})

describe('sanitizeSeed / parseSeed', () => {
  it.each([
    ['42', '42'],
    ['4a2', '42'],
    ['-7', '7'],
    ['1.5', '15'],
    ['1e3', '13'],
    [' 12 ', '12'],
    ['abc', ''],
    ['', ''],
    ['٣', ''],
  ])('sanitizeSeed(%j) → %j: остаются только цифры 0–9', (input, out) => {
    expect(sanitizeSeed(input)).toBe(out)
  })

  it('пустой seed — null: сервер выберет случайный и сохранит его', () => {
    expect(parseSeed('')).toBeNull()
  })

  it('seed — число, ведущие нули не меняют значение', () => {
    expect(parseSeed('42')).toBe(42)
    expect(parseSeed('007')).toBe(7)
  })

  it('ноль — настоящий seed, а не «пусто»', () => {
    expect(parseSeed('0')).toBe(0)
  })
})

describe('canLaunch', () => {
  const ok = makeDraft()
  const bad = makeDraft({
    validation: { ok: false, errors: [{ field: 'effects.reject_rate', message: 'больше 50%' }], warnings: [] },
  })

  it('проверенные условия без правок — можно', () => {
    expect(canLaunch(ok, false, false)).toBe(true)
  })

  it('непроверенные условия без правок — нельзя', () => {
    expect(canLaunch(bad, false, false)).toBe(false)
  })

  it('с несохранёнными правками — можно: запуск сначала сохранит их и дождётся проверки сервера', () => {
    expect(canLaunch(bad, true, false)).toBe(true)
  })

  it('во время запроса — нельзя, даже если всё проверено', () => {
    expect(canLaunch(ok, false, true)).toBe(false)
    expect(canLaunch(bad, true, true)).toBe(false)
  })
})

describe('подсказки условий', () => {
  it('рост цикла: во что превратится идеальный цикл к последнему дню', () => {
    expect(cycleGrowthHint(30, 1.3)).toBe('цикл 30 → 39.0 с')
    expect(cycleGrowthHint(24, 1.25)).toBe('цикл 24 → 30.0 с')
  })

  it('множитель 1 и меньше — замедления нет', () => {
    expect(cycleGrowthHint(30, 1)).toBe('без постепенного замедления')
    expect(cycleGrowthHint(30, 0.9)).toBe('без постепенного замедления')
  })

  it('доля брака в процентах выпуска', () => {
    expect(rejectRateHint(0.05)).toBe('5.0% выпуска')
    expect(rejectRateHint(0)).toBe('0.0% выпуска')
    expect(rejectRateHint(0.125)).toBe('12.5% выпуска')
  })
})

describe('fieldTitle', () => {
  it('путь поля из ответа сервера → подпись поля формы', () => {
    expect(fieldTitle('effects.reject_rate')).toBe('Доля брака')
    expect(fieldTitle('effects.cycle_multiplier_end')).toBe('Рост цикла')
    expect(fieldTitle('baseline.target_good')).toBe('Задание')
    expect(fieldTitle('schedule.break_offset_minutes')).toBe('Перерыв')
  })

  it('неизвестный путь показывается как есть, а не теряется', () => {
    expect(fieldTitle('spec.unknown')).toBe('spec.unknown')
  })
})
