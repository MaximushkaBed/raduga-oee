/**
 * Строки таблицы сравнения двух смен (экраны 02 и 16). Все числа — с сервера
 * (`GET /shifts/{id}/analysis`), здесь только форматирование; неизвестное — «—», не 0.
 */
import { date, fulfillmentPercent, int, minutes, pct } from '../../shared/format'
import type { Analysis } from '../../shared/types'

/** Строки таблицы сравнения: подпись и форматирование значения одной смены. */
export const COMPARE_ROWS: [string, (a: Analysis) => string][] = [
  ['Дата', (a) => date(a.context.date)],
  ['Изделие', (a) => a.context.product],
  [
    'Идеальный цикл × гнёзда',
    (a) => `${a.metrics.ideal_cycle_s} с × ${a.metrics.active_cavities} = ${a.metrics.ideal_seconds_per_unit} с/шт`,
  ],
  ['Данные', (a) => completenessText(a.metrics)],
  ['Плановое время', (a) => minutes(a.metrics.planned_seconds)],
  ['Работа', (a) => minutes(a.metrics.run_seconds)],
  ['Простой', (a) => minutes(a.metrics.stop_seconds)],
  ['Нет связи', (a) => minutes(a.metrics.no_signal_seconds)],
  ['Произведено, шт', (a) => int(a.metrics.produced)],
  ['Брак, шт', (a) => int(a.metrics.rejected)],
  ['Годные / задание', (a) => `${int(a.metrics.good)} / ${int(a.metrics.target_good)}`],
  ['Выполнение задания', (a) => fulfillmentPercent(a.metrics.fulfillment)],
  ['Доступность A', (a) => pct(a.metrics.availability, 1)],
  ['Производительность P', (a) => pct(a.metrics.performance, 1)],
  ['Качество Q', (a) => pct(a.metrics.quality, 1)],
  ['OEE', (a) => pct(a.metrics.oee, 1)],
  ['Остановок', (a) => String(a.events.length)],
  ['Эпизодов замедления', (a) => String(a.episodes.length)],
  ['Потеря темпа от замедлений, шт', (a) => int(a.metrics.losses?.slowdown_units)],
]

/** Полнота данных смены: полные, смена ещё идёт или частичные с покрытием. */
function completenessText(m: Analysis['metrics']): string {
  if (m.complete) return 'Полные'
  if (m.open) return 'Смена идёт'
  return `Частичные, покрытие ${pct(m.coverage, 1)}`
}
