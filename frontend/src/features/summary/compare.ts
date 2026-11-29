/**
 * Чистая логика сравнения двух смен на экране 16: выбор по умолчанию, подпись смены в списке, строки
 * таблицы и обновление адреса. Все числа — с сервера (`GET /shifts/{id}/analysis`), здесь только
 * форматирование; неизвестное — «—», не 0.
 */
import { date, int, minutes, pct } from '../../shared/format'
import type { Analysis } from '../../shared/types'
import type { ShiftOption, Summary } from './types'

/**
 * Начальная пара: из `?a=&b=` (чтобы «назад» со смены вернул сравнение), иначе первые две смены дня,
 * иначе первые две доступные смены; пустая строка — выбирать не из чего.
 */
export function defaultComparePair(o: Summary, a: string | null, b: string | null): [string, string] {
  const options = o.all_shifts
  return [
    a ?? o.machines[0]?.shift_id ?? options[0]?.shift_id ?? '',
    b ?? o.machines[1]?.shift_id ?? options[1]?.shift_id ?? '',
  ]
}

/** Подпись смены в выпадающем списке: «станок · смена · дата». */
export const shiftOptionLabel = (s: ShiftOption): string => `${s.machine} · ${s.shift} · ${date(s.date)}`

/** Можно ли сравнивать: обе смены выбраны и они разные. */
export const canCompare = (a: string, b: string): boolean => Boolean(a && b && a !== b)

/** Адрес после успешного сравнения: пара сохраняется в `?a=&b=`. Исходный объект не меняется. */
export function withComparePair(search: URLSearchParams, a: string, b: string): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('a', a)
  next.set('b', b)
  return next
}

/** Новый день — новые смены, поэтому выбор для сравнения сбрасывается. Исходный объект не меняется. */
export function withDay(search: URLSearchParams, day: string): URLSearchParams {
  const next = new URLSearchParams(search)
  next.set('date', day)
  next.delete('a')
  next.delete('b')
  return next
}

/** Строки таблицы сравнения: подпись и форматирование значения одной смены. */
export const COMPARE_ROWS: [string, (a: Analysis) => string][] = [
  ['Дата', (a) => date(a.context.date)],
  ['Изделие', (a) => a.context.product],
  [
    'Идеальный цикл × гнёзда',
    (a) => `${a.metrics.ideal_cycle_s} с × ${a.metrics.active_cavities} = ${a.metrics.ideal_seconds_per_unit} с/шт`,
  ],
  [
    'Данные',
    (a) =>
      a.metrics.complete
        ? 'Полные'
        : a.metrics.open
          ? 'Смена идёт'
          : `Частичные, покрытие ${pct(a.metrics.coverage, 1)}`,
  ],
  ['Плановое время', (a) => minutes(a.metrics.planned_seconds)],
  ['Работа', (a) => minutes(a.metrics.run_seconds)],
  ['Простой', (a) => minutes(a.metrics.stop_seconds)],
  ['Нет связи', (a) => minutes(a.metrics.no_signal_seconds)],
  ['Произведено, шт', (a) => int(a.metrics.produced)],
  ['Брак, шт', (a) => int(a.metrics.rejected)],
  ['Годные / задание', (a) => `${int(a.metrics.good)} / ${int(a.metrics.target_good)}`],
  ['Выполнение задания', (a) => pct(a.metrics.fulfillment, 1)],
  ['Доступность A', (a) => pct(a.metrics.availability, 1)],
  ['Производительность P', (a) => pct(a.metrics.performance, 1)],
  ['Качество Q', (a) => pct(a.metrics.quality, 1)],
  ['OEE', (a) => pct(a.metrics.oee, 1)],
  ['Остановок', (a) => String(a.events.length)],
  ['Эпизодов замедления', (a) => String(a.episodes.length)],
  ['Потеря темпа от замедлений, шт', (a) => (a.metrics.losses ? int(a.metrics.losses.slowdown_units) : '—')],
]
