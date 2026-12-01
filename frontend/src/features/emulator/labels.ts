/**
 * Подписи раздела «Сценарии» без JSX: статус прогона, подсказка скорости, условия сценария,
 * состояние станка на живом экране. Только отображение — состояние прогона ведёт сервер.
 */
import { int, minutes, pct, STATE_TITLES } from '../../shared/format'
import { STOP_PROFILE_LABELS } from '../../shared/stopProfiles'
import type { LiveMetrics, RunInfo, ScenarioSpec } from '../../shared/types'
import { SHIFT_SECONDS } from './constants'

/** Подписи статусов прогона: воспроизведение одной смены (живой эмулятор) и список прогонов. */
export const RUN_STATUS: Record<RunInfo['status'], string> = {
  running: 'Идёт',
  paused: 'Пауза',
  completed: 'Смена завершена',
  failed: 'Ошибка',
}

/** Вид запуска в общем списке прогонов: многодневный сценарий с прогнозом или повтор одной реальной смены. */
export const RUN_KIND: Record<RunInfo['kind'], string> = {
  scenario: 'Сценарий',
  replay: 'Повтор смены',
}

/** Прогон по сценарию идёт несколько дней (экраны 06 и 07): завершается сценарий, а не одна смена. */
export const SCENARIO_RUN_STATUS: Record<RunInfo['status'], string> = {
  ...RUN_STATUS,
  completed: 'Сценарий завершён',
}

/** Сколько реального времени займёт смена при выбранной скорости. */
export function speedHint(speed: number, shiftSeconds: number = SHIFT_SECONDS): string {
  const sec = shiftSeconds / speed
  if (sec >= 3600) return `смена ≈ ${Math.round(sec / 3600)} ч`
  if (sec >= 60) return `смена ≈ ${Math.round(sec / 60)} мин`
  return `смена ≈ ${Math.round(sec)} с`
}

/** Прогон закончился (успешно или с ошибкой): управлять скоростью и паузой уже нечем. */
export function isRunFinished(status: RunInfo['status']): boolean {
  return status === 'completed' || status === 'failed'
}

/** Колонка «Шаблон» списка прогонов: сценарий или воспроизводимая смена, и станок. */
export function runTemplateTitle(r: RunInfo): string {
  return r.kind === 'scenario' ? `${r.scenario?.name} · ${r.machine}` : `${r.template?.shift} · ${r.machine}`
}

/** Условия сценария одной строкой: только включённые эффекты, брак — всегда. */
export function scenarioConditions(effects: ScenarioSpec['effects']): string {
  return [
    effects.stop_profile && effects.stop_profile !== 'mixed'
      ? STOP_PROFILE_LABELS[effects.stop_profile].toLowerCase()
      : null,
    effects.cycle_multiplier_end > 1 ? `цикл до ×${effects.cycle_multiplier_end}` : null,
    effects.raw_material_delays ? 'перебои сырья' : null,
    effects.signal_gaps ? 'пропуски связи' : null,
    `брак ${(effects.reject_rate * 100).toFixed(0)}%`,
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * Состояние станка на живом экране. Текущее состояние есть только у идущей смены (`live`);
 * после завершения — «Смена закрыта», иначе неизвестно («—»), а не «простой».
 */
export function machineStateLabel(lm: LiveMetrics | null | undefined, status: RunInfo['status']): string {
  if (lm?.current_state) return STATE_TITLES[lm.current_state]
  return status === 'completed' ? 'Смена закрыта' : '—'
}

/** Подпись под счётчиком выпуска: последний пришедший цикл. */
export function lastCycleHint(lastCycle: RunInfo['last_cycle']): string {
  return lastCycle ? `последний цикл №${lastCycle.no} · ${lastCycle.duration_s} с` : 'циклов ещё нет'
}

/** Счётчики поступивших событий над лентой; отсутствующий счётчик — ноль, лента ещё пуста. */
export function feedCounts(counts: RunInfo['counts']): string {
  return (
    `циклов ${int(counts?.cycles ?? 0)} · состояний ${int(counts?.state_changes ?? 0)} · сообщений ` +
    `${int(counts?.messages ?? 0)} · записей мастера ${int(counts?.notes ?? 0)}`
  )
}

/** Форматтеры строк сверки «прогон ↔ исходная смена». */
const num = (v: number | null) => int(v)
const mins = (v: number | null) => minutes(v)
const p1 = (v: number | null) => pct(v, 1)

/** Строки сверки «прогон ↔ исходная смена»: при честном воспроизведении все значения совпадают. */
export const COMPARE_ROWS: [string, string, (v: number | null) => string][] = [
  ['produced', 'Произведено, шт', num],
  ['rejected', 'Брак, шт', num],
  ['good', 'Годные, шт', num],
  ['shortfall', 'Недовыпуск, шт', num],
  ['run_seconds', 'Работа', mins],
  ['stop_seconds', 'Простой', mins],
  ['availability', 'Доступность', p1],
  ['performance', 'Производительность', p1],
  ['quality', 'Качество', p1],
  ['oee', 'OEE', p1],
]
