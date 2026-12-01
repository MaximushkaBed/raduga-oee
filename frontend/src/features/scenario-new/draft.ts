/**
 * Правила экрана 05 «Новый сценарий» без JSX: начальные значения формы, тела запросов
 * `POST /scenario-drafts` и `PATCH /scenario-drafts/{id}`, признак несохранённых правок, seed,
 * подписи условий и ошибок проверки.
 *
 * Проверку условий выполняет сервер (`validation`); здесь только то, что нужно интерфейсу:
 * когда кнопка доступна и что отправить. `expected_revision` — оптимистичная блокировка черновика
 * (ADR-0006): правка из другой вкладки даст 409, а не затрёт чужие изменения.
 */
import type { Draft, ScenarioSpec } from '../../shared/types'
import { plural } from '../../shared/plural'
import type { Baseline } from './types'

/** Значения формы «Основные параметры» до формирования черновика. */
export interface ScenarioFormValues {
  name: string
  machine: string
  days: number
  description: string
}

export const DEFAULT_NAME = 'Постепенное замедление'
export const DEFAULT_DESCRIPTION =
  'Постепенное увеличение времени цикла. Периодические задержки сырья и пропуски связи.'
/** Примеры можно уточнить перед отправкой модели. Норматив, станок и даты выбираются отдельно. */
export const SCENARIO_EXAMPLES = [
  { name: DEFAULT_NAME, description: DEFAULT_DESCRIPTION },
  {
    name: 'Стабильный выпуск',
    description: 'Станок работает в обычном темпе без фоновых остановок. Сырьё подают вовремя, связь устойчивая.',
  },
  {
    name: 'Длительная переналадка',
    description: 'В каждую смену один раз меняют пресс-форму. Переналадка занимает от 30 до 60 минут. Сырьё есть.',
  },
  {
    name: 'Короткие отказы оборудования',
    description:
      'В течение смены станок останавливается от двух до четырёх раз из-за кратковременных отказов. Каждый длится от 3 до 8 минут. Переналадок и задержек сырья нет.',
  },
]
export const DEFAULT_DAYS = 21
/** Станок по умолчанию, если у пользователя нет ни одного станка с `scenarios.create`. */
export const FALLBACK_MACHINE = 'TPA-01'
/** Варианты длительности сценария, дней. */
export const DURATION_OPTIONS = [7, 14, 21, 28]

/**
 * Начальные значения формы: предзаполнение из адреса (`?machine=&name=&description=`, переход с экрана 11),
 * иначе значения по умолчанию; станок — первый из доступных пользователю.
 */
export function initialFormValues(search: URLSearchParams, machines: string[]): ScenarioFormValues {
  return {
    name: search.get('name') ?? DEFAULT_NAME,
    machine: search.get('machine') ?? machines[0] ?? FALLBACK_MACHINE,
    days: DEFAULT_DAYS,
    description: search.get('description') ?? DEFAULT_DESCRIPTION,
  }
}

/** Тело `POST /scenario-drafts`; график пока один — одна дневная смена. */
export function buildDraftCreate(v: ScenarioFormValues) {
  return { name: v.name, machine_id: v.machine, duration_days: v.days, schedule: 'day', description: v.description }
}

/**
 * Можно ли формировать сценарий: не идёт другой запрос, выбран станок и у него есть норматив
 * (базовые параметры наследуются из него, а не вводятся).
 */
export function canFormScenario(busy: boolean, machine: string, baseline: Baseline | null): boolean {
  return !busy && !!machine && !!baseline?.ideal_cycle_s
}

/** Подпись варианта длительности: «7 дней», «21 день». */
export function daysLabel(d: number): string {
  return `${d} ${plural(d, 'день', 'дня', 'дней')}`
}

/** Локальные правки черновика в редакторе. */
export interface DraftEdits {
  effects: ScenarioSpec['effects']
  target: number
  description: string
}

/** Правки из ответа сервера: новый ответ (сохранение, формирование заново) заменяет локальные значения. */
export function editsFromDraft(d: Draft): DraftEdits {
  return { effects: d.spec.effects, target: d.spec.baseline.target_good, description: d.description }
}

/** Есть ли несохранённые правки относительно черновика с сервера. */
export function isDraftDirty(d: Draft, e: DraftEdits): boolean {
  // effects — плоский объект с постоянным порядком ключей, поэтому сравнение через JSON корректно
  return (
    JSON.stringify(e.effects) !== JSON.stringify(d.spec.effects) ||
    e.target !== d.spec.baseline.target_good ||
    e.description !== d.description
  )
}

/** Тело `PATCH /scenario-drafts/{id}` с ревизией, которую видел пользователь. */
export function buildDraftPatch(d: Draft, e: DraftEdits) {
  return {
    expected_revision: d.revision,
    effects: e.effects,
    baseline: { target_good: e.target },
    description: e.description,
  }
}

/** В поле seed — только цифры. */
export function sanitizeSeed(input: string): string {
  return input.replace(/\D/g, '')
}

/** Seed для запуска: пустой — `null`, сервер выберет случайный и сохранит его для воспроизведения. */
export function parseSeed(seed: string): number | null {
  return seed ? Number(seed) : null
}

/**
 * Кнопка «Запустить» доступна, если не идёт запрос и условия проверены сервером. С несохранёнными
 * правками запуск тоже доступен: сначала сохранение, затем проверка сервера.
 */
export function canLaunch(d: Draft, dirty: boolean, busy: boolean): boolean {
  return !busy && (d.validation.ok || dirty)
}

/** Подсказка к росту цикла: во что превратится идеальный цикл к последнему дню. */
export function cycleGrowthHint(idealCycleS: number, multiplier: number): string {
  return multiplier > 1
    ? `цикл ${idealCycleS} → ${(idealCycleS * multiplier).toFixed(1)} с`
    : 'без постепенного замедления'
}

/** Доля брака в процентах выпуска. */
export function rejectRateHint(rate: number): string {
  return `${(rate * 100).toFixed(1)}% выпуска`
}

/** Подписи полей для ошибок проверки условий (сервер возвращает путь поля в спецификации). */
const FIELD_TITLES: Record<string, string> = {
  'effects.stop_profile': 'Фоновые остановки',
  'effects.cycle_multiplier_end': 'Рост цикла',
  'effects.reject_rate': 'Доля брака',
  'baseline.target_good': 'Задание',
  'schedule.break_offset_minutes': 'Перерыв',
}

/** Подпись поля ошибки; неизвестный путь показывается как есть. */
export function fieldTitle(field: string): string {
  return FIELD_TITLES[field] ?? field
}
