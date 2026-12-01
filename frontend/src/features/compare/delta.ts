/**
 * Изменение показателя к первой смене в таблице сравнения (экраны 02 и 16) — без JSX.
 *
 * Это разница уже полученных с сервера значений (`GET /shifts/{id}/analysis`), а не новый расчёт:
 * производственные числа по-прежнему считает только backend. Разница берётся из округлённых значений,
 * которые видны в таблице, — иначе «76,0% → 79,8%» могло бы подписаться как «▲ 3,9 п.п.».
 * Цвет — по смыслу показателя, а не по знаку: рост простоя плохо, рост OEE хорошо.
 */
import { int } from '../../shared/format'
import type { Analysis } from '../../shared/types'

/** Единица разницы: доли — в процентных пунктах, время — в минутах, изделия — в штуках, события — числом. */
type Unit = 'pp' | 'min' | 'pcs' | 'count'

interface DeltaSpec {
  value: (a: Analysis) => number | null | undefined
  unit: Unit
  /** Что лучше: рост (`up`) или снижение (`down`). */
  better: 'up' | 'down'
}

/**
 * Строки таблицы, у которых показывается изменение; ключ — подпись строки из `rows.ts`.
 * Дата, изделие, цикл, «Данные», плановое время и работа не оцениваются: «больше» у них не лучше и не хуже.
 */
export const DELTA_ROWS: Record<string, DeltaSpec> = {
  Простой: { value: (a) => a.metrics.stop_seconds, unit: 'min', better: 'down' },
  'Нет связи': { value: (a) => a.metrics.no_signal_seconds, unit: 'min', better: 'down' },
  'Произведено, шт': { value: (a) => a.metrics.produced, unit: 'pcs', better: 'up' },
  'Брак, шт': { value: (a) => a.metrics.rejected, unit: 'pcs', better: 'down' },
  // в строке «годные / задание» сравниваются годные: задание — вход, а не результат смены
  'Годные / задание': { value: (a) => a.metrics.good, unit: 'pcs', better: 'up' },
  'Выполнение задания': { value: (a) => a.metrics.fulfillment, unit: 'pp', better: 'up' },
  'Доступность A': { value: (a) => a.metrics.availability, unit: 'pp', better: 'up' },
  'Производительность P': { value: (a) => a.metrics.performance, unit: 'pp', better: 'up' },
  'Качество Q': { value: (a) => a.metrics.quality, unit: 'pp', better: 'up' },
  OEE: { value: (a) => a.metrics.oee, unit: 'pp', better: 'up' },
  Остановок: { value: (a) => a.events.length, unit: 'count', better: 'down' },
  'Эпизодов замедления': { value: (a) => a.episodes.length, unit: 'count', better: 'down' },
  'Потеря темпа от замедлений, шт': { value: (a) => a.metrics.losses?.slowdown_units, unit: 'pcs', better: 'down' },
}

export interface Delta {
  /** ▲ рост, ▼ снижение, = без изменения. */
  arrow: '▲' | '▼' | '='
  /** Модуль разницы с единицей: «3,8 п.п.», «5 мин», «1 200 шт»; пусто при «=». */
  text: string
  /** good — изменение к лучшему, bad — к худшему, same — без изменения. */
  tone: 'good' | 'bad' | 'same'
  /** Подсказка для экранного диктора: «больше на», «меньше на», «без изменений». */
  spoken: string
}

const pp1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })

/** Значение в тех же единицах и с тем же округлением, что в таблице (`shared/format.ts`). */
function shown(v: number, unit: Unit): number {
  if (unit === 'pp') return Math.round(v * 1000) / 10
  if (unit === 'min') return Math.round(v / 60)
  return Math.round(v)
}

function formatAbs(d: number, unit: Unit): string {
  const abs = Math.abs(d)
  if (unit === 'pp') return `${pp1.format(abs)} п.п.`
  if (unit === 'min') return `${int(abs)} мин`
  if (unit === 'pcs') return `${int(abs)} шт`
  return int(abs)
}

/**
 * Изменение строки `label` у смены `other` относительно первой смены `base`.
 * `null` — разницу не показываем: строка не оценивается, одно из значений неизвестно («—» не равно 0)
 * или изделия разные, а строка в штуках (штуки разных изделий напрямую не сравнимы).
 */
export function compareDelta(label: string, base: Analysis, other: Analysis): Delta | null {
  const spec = DELTA_ROWS[label]
  if (!spec) return null
  if (spec.unit === 'pcs' && base.context.product !== other.context.product) return null
  const a = spec.value(base)
  const b = spec.value(other)
  if (a == null || b == null) return null
  // целые десятые доли пункта — без ошибки плавающей точки вида 3,8000000001
  const d = Math.round((shown(b, spec.unit) - shown(a, spec.unit)) * 10) / 10
  if (d === 0) return { arrow: '=', text: '', tone: 'same', spoken: 'без изменений' }
  const up = d > 0
  return {
    arrow: up ? '▲' : '▼',
    text: formatAbs(d, spec.unit),
    tone: up === (spec.better === 'up') ? 'good' : 'bad',
    spoken: up ? 'больше на' : 'меньше на',
  }
}
