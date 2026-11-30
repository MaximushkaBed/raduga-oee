/**
 * Тёмный график «годные по сменам» для экранов 06 (симуляция) и 07 (прогноз) — SVG, ADR-0012.
 *
 * Ось X — расписание сценария по индексам дней (D01…D21), а не по времени: смены идут раз в день,
 * и равный шаг читается проще. Будущие дни показаны только подписями оси — значений там нет:
 * на виртуальный момент прогона эти смены ещё не наступили.
 */
import { useId, useState } from 'react'
import { date, int } from '../../shared/format'
import type { ForecastInfo, ForecastView } from '../../shared/types'

const W = 860
const H = 300
/** Запас оси Y снизу и сверху от крайних значений; границы затем округляются до сотен. */
const Y_FLOOR = 0.95
const Y_HEADROOM = 1.03
/** Примерное число подписей дат на оси X, чтобы при 21–28 днях они не слипались. */
const X_LABELS = 6
const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек']

/** `2026-11-05` → «5 ноя». Разбор строки, без Date: дата уже местная, пояс не нужен. */
const shortDate = (d: string) => {
  const [, mm, dd] = d.split('-')
  return `${Number(dd)} ${MONTHS_SHORT[Number(mm) - 1]}`
}

/** День расписания сценария: код смены (D01…) и местная дата. */
export interface ChartDay {
  shift: string
  date: string
}

/**
 * Годные по сменам: наблюдения (только уже наступившие смены), выпущенные прогнозы с диапазоном,
 * факт целевой смены после проверки. Будущие смены показаны только как ось расписания, без значений.
 *
 * Линия наблюдений соединяет только полные смены; неполные — отдельные точки другого вида, потому что
 * их «годные» относятся лишь к зарегистрированной части смены.
 *
 * @param days расписание сценария (`scheduleDays`), задаёт ось X.
 * @param target задание на смену — горизонтальная линия «План».
 * @param highlight id прогноза, который выделить крупнее.
 */
export function ForecastChart({
  days,
  view,
  target,
  highlight,
}: {
  days: ChartDay[]
  view: ForecastView
  target: number
  highlight?: string | null
}) {
  const [selectedShift, select] = useState<string | null>(null)
  const hintId = useId()
  const pad = { l: 56, r: 16, t: 30, b: 34 }
  // код смены → позиция на оси X
  const idx = new Map(days.map((d, i) => [d.shift, i]))
  // ось Y охватывает задание, все наблюдения и все диапазоны прогнозов
  const values: number[] = [target]
  view.observations.forEach((o) => o.good != null && values.push(o.good))
  view.forecasts.forEach((f) => values.push(f.range_low, f.range_high))
  const lo = Math.floor((Math.min(...values) * Y_FLOOR) / 100) * 100
  // минимальный размах — одна сотня: при задании 0 и без значений lo = hi, и шаг подписей оси был бы
  // нулевым (бесконечный цикл ниже)
  const hi = Math.max(Math.ceil((Math.max(...values) * Y_HEADROOM) / 100) * 100, lo + 100)
  const lastIndex = Math.max(days.length - 1, 1)
  const sx = (i: number) => pad.l + (i / lastIndex) * (W - pad.l - pad.r)
  // hi > lo всегда (см. выше), деления на ноль нет
  const sy = (v: number) => pad.t + (1 - (v - lo) / (hi - lo)) * (H - pad.t - pad.b)
  const complete = view.observations.filter((o) => o.complete && o.good != null)
  const linePts = complete.map((o) => `${sx(idx.get(o.shift) ?? 0).toFixed(1)},${sy(o.good!).toFixed(1)}`).join(' ')
  // «Сейчас» — у последней наступившей смены
  const nowIdx = view.observations.length ? (idx.get(view.observations[view.observations.length - 1].shift) ?? 0) : null
  const step = Math.max(1, Math.round(days.length / X_LABELS))
  // пять равных делений оси Y
  const ticks: number[] = []
  for (let v = lo; v <= hi; v += (hi - lo) / 5) ticks.push(Math.round(v))

  // Диапазоны всех выпущенных прогнозов — одна полоса по целевым сменам: многоугольник идёт по верхним
  // границам слева направо и возвращается по нижним справа налево.
  const fs = [...view.forecasts].sort((a, b) => (idx.get(a.target_shift) ?? 0) - (idx.get(b.target_shift) ?? 0))
  const band =
    fs.length > 0
      ? fs.map((f) => `${sx(idx.get(f.target_shift) ?? 0).toFixed(1)},${sy(f.range_high).toFixed(1)}`).join(' ') +
        ' ' +
        [...fs]
          .reverse()
          .map((f) => `${sx(idx.get(f.target_shift) ?? 0).toFixed(1)},${sy(f.range_low).toFixed(1)}`)
          .join(' ')
      : ''

  const selectedIndex = days.findIndex((day) => day.shift === selectedShift)
  const day = days[selectedIndex]
  const observation = day && view.observations.find((o) => o.shift === day.shift)
  const forecast = day && fs.find((f) => f.target_shift === day.shift)
  const fact = forecast?.evaluation?.status === 'evaluated' ? forecast.evaluation.actual_good : null

  return (
    <div
      className="forecast-inspector"
      role="group"
      tabIndex={days.length ? 0 : undefined}
      aria-label="Значения по сменам. Переключайте смены стрелками вправо и влево."
      aria-describedby={day ? hintId : undefined}
      onFocus={() => select((current) => current ?? days[nowIdx ?? 0]?.shift ?? null)}
      onBlur={() => select(null)}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') select(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          select(null)
          return
        }
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
        e.preventDefault()
        const next = selectedIndex + (e.key === 'ArrowRight' ? 1 : -1)
        select(days[Math.max(0, Math.min(days.length - 1, next))]?.shift ?? null)
      }}
    >
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="fchart"
        role="img"
        aria-label="Годные изделия по сменам: наблюдения и прогноз"
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(v)} y2={sy(v)} className="grid" />
            <text x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
              {int(v)}
            </text>
          </g>
        ))}
        <line x1={pad.l} x2={W - pad.r} y1={sy(target)} y2={sy(target)} className="plan" />
        <text x={W - pad.r - 4} y={sy(target) - 6} textAnchor="end" className="tick">
          План {int(target)}
        </text>
        {fs.length > 1 && <polygon points={band} className="band" />}
        {/* из одной точки многоугольник не построить — единственный прогноз показан узкой полосой */}
        {fs.length === 1 && (
          <rect
            x={sx(idx.get(fs[0].target_shift) ?? 0) - 8}
            y={sy(fs[0].range_high)}
            width={16}
            height={sy(fs[0].range_low) - sy(fs[0].range_high)}
            rx={4}
            className="band"
          />
        )}
        {nowIdx !== null && (
          <g>
            <line x1={sx(nowIdx)} x2={sx(nowIdx)} y1={pad.t - 6} y2={H - pad.b} className="now" />
            <rect x={sx(nowIdx) - 34} y={4} width={68} height={20} rx={10} className="now-pill" />
            <text x={sx(nowIdx)} y={18} textAnchor="middle" className="now-text">
              Сейчас
            </text>
          </g>
        )}
        {complete.length > 1 && <polyline points={linePts} className="obs" />}
        {view.observations.map((o) =>
          o.good == null ? null : (
            <circle
              key={o.shift}
              cx={sx(idx.get(o.shift) ?? 0)}
              cy={sy(o.good)}
              r={o.complete ? 3 : 4}
              className={o.complete ? 'obs-dot' : 'obs-partial'}
            >
              <title>{`${o.shift}: ${int(o.good)} годных${o.complete ? '' : ' (только наблюдаемая часть — неполные данные)'}`}</title>
            </circle>
          ),
        )}
        {fs.map((f) => (
          <ForecastMark
            key={f.id}
            forecast={f}
            x={sx(idx.get(f.target_shift) ?? 0)}
            scaleY={sy}
            highlighted={highlight === f.id}
          />
        ))}
        {days.map((d, i) =>
          i % step === 0 || i === days.length - 1 ? (
            <text key={d.shift} x={sx(i)} y={H - 10} textAnchor="middle" className="tick">
              {shortDate(d.date)}
            </text>
          ) : null,
        )}
        {day && (
          <line x1={sx(selectedIndex)} x2={sx(selectedIndex)} y1={pad.t} y2={H - pad.b} className="forecast-cursor" />
        )}
        {days.map((d, i) => {
          const left = i === 0 ? pad.l : (sx(i - 1) + sx(i)) / 2
          const right = i === days.length - 1 ? W - pad.r : (sx(i + 1) + sx(i)) / 2
          return (
            <rect
              key={d.shift}
              data-shift={d.shift}
              x={left}
              width={right - left}
              y={pad.t}
              height={H - pad.b - pad.t}
              fill="transparent"
              onPointerEnter={() => select(d.shift)}
              onPointerDown={() => select(d.shift)}
            />
          )
        })}
      </svg>
      {day && (
        <div
          id={hintId}
          role="tooltip"
          className="forecast-tooltip"
          style={{ left: `clamp(0px, calc(${(100 * sx(selectedIndex)) / W}% - 7rem), max(0px, 100% - 14rem))` }}
        >
          <strong>
            {day.shift} · {date(day.date)}
          </strong>
          <span>План {int(forecast?.target_good ?? observation?.target_good ?? target)} шт</span>
          {forecast && (
            <>
              <span>Прогноз {int(forecast.predicted_good)} шт</span>
              <span>
                Диапазон {int(forecast.range_low)}–{int(forecast.range_high)} шт
              </span>
            </>
          )}
          {fact != null ? (
            <span>Факт {int(fact)} шт</span>
          ) : observation ? (
            <span>
              {observation.complete ? 'Выпуск' : 'Неполные данные'} ·{' '}
              {observation.good == null ? 'выпуск неизвестен' : `${int(observation.good)} шт`}
            </span>
          ) : (
            <span>Факт пока неизвестен</span>
          )}
        </div>
      )}
    </div>
  )
}

/** Прогноз на оси: вертикальный отрезок диапазона, точка прогноза и, после проверки, точка факта. */
function ForecastMark({
  forecast,
  x,
  scaleY,
  highlighted,
}: {
  forecast: ForecastInfo
  x: number
  scaleY: (v: number) => number
  highlighted: boolean
}) {
  return (
    <g>
      <line x1={x} x2={x} y1={scaleY(forecast.range_high)} y2={scaleY(forecast.range_low)} className="range-tick" />
      <circle
        cx={x}
        cy={scaleY(forecast.predicted_good)}
        r={highlighted ? 7 : 5}
        className={`fc-dot${highlighted ? ' hl' : ''}`}
      >
        <title>{`Прогноз ${forecast.target_shift}: ${int(forecast.predicted_good)} (${int(forecast.range_low)}–${int(forecast.range_high)})`}</title>
      </circle>
      {forecast.evaluation?.status === 'evaluated' && forecast.evaluation.actual_good != null && (
        <circle cx={x} cy={scaleY(forecast.evaluation.actual_good)} r={4} className="fact-dot">
          <title>{`Факт ${forecast.target_shift}: ${int(forecast.evaluation.actual_good)}`}</title>
        </circle>
      )}
    </g>
  )
}

export function ForecastLegend() {
  return (
    <div className="flegend">
      <span>
        <i className="lg-obs" /> Наблюдения (полные смены)
      </span>
      <span>
        <i className="lg-fc" /> Прогноз
      </span>
      <span>
        <i className="lg-band" /> Диапазон по разбросу истории
      </span>
      <span>
        <i className="lg-fact" /> Факт после проверки
      </span>
      <span>
        <i className="lg-partial" /> Неполная смена
      </span>
    </div>
  )
}
