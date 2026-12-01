/**
 * Графики смены на SVG (ADR-0012): циклы, лента состояний, накопленный выпуск (экраны 01, 03, 04, эмулятор).
 * Без библиотеки намеренно: нужны честные разрывы линии там, где циклов нет, штриховка «нет связи»
 * и кликабельные эпизоды. Ширина viewBox = ширина графика в CSS-пикселях (`useChartWidth`), чтобы
 * подписи читались на телефоне; ось X — миллисекунды эпохи, подписи — время Алматы.
 */
import { useId, useMemo } from 'react'
import { Link } from 'react-router-dom'
import type { Analysis, Episode, StateRow } from '../../shared/types'
import { int, ms, range, STATE_TITLES, time, timeSec } from '../../shared/format'
import { useChartWidth } from './useChartWidth'

/** Запасная ширина viewBox — до первого замера и там, где замерить нельзя (тесты). */
const FALLBACK_W = 820
/**
 * Поля слева и справа у графиков циклов и выпуска и у ленты состояний под ними: одно время — на одной
 * вертикали. Слева помещаются подписи оси Y вида «1 500».
 */
const PAD_X = { l: 52, r: 12 }
/** Уже этой области построения подписи короткого окна (с секундами) не помещаются впятером. */
const NARROW_PLOT = 420
const HOUR_MS = 3_600_000
/** Шаг подписей оси времени для полной смены. */
const HOUR_TICK_STEP_MS = 2 * HOUR_MS
/** Окно короче этого (экраны 03, 04) подписывается с секундами пятью равными делениями. */
const SHORT_WINDOW_MS = 3 * HOUR_MS
/**
 * Допуск стыка циклов: если следующий цикл начался позже конца предыдущего на секунду и больше,
 * между ними был разрыв (остановка, перерыв, нет связи) и линия прерывается. Так же (`>= 1 с`) серия
 * циклов рвётся у сервера (`CONTIGUITY_TOLERANCE_S` в `backend/app/shifts/metrics.py`).
 */
const CYCLE_GAP_TOLERANCE_MS = 1000
/** Нижняя граница оси Y — 75 % идеального цикла, чтобы линия идеала не лежала на оси. */
const CYCLE_Y_FLOOR = 0.75
/** Запас сверху над самым долгим циклом. */
const CYCLE_Y_HEADROOM = 1.15
/** Запас сверху над заданием или выпуском на графике «Выпуск». */
const OUTPUT_Y_HEADROOM = 1.08
/** Зазор между соседними интервалами ленты состояний, px viewBox: границы видны и без цвета. */
const STATE_GAP = 1.5

/**
 * Подписи каждые 2 ч, начиная с первого целого часа не раньше начала. Пояс Алматы — целый час от UTC,
 * поэтому целый час UTC совпадает с целым местным часом: 08:00, 10:00 … 16:00.
 */
function hourTicks(start: number, end: number) {
  const out: number[] = []
  for (let t = Math.ceil(start / HOUR_MS) * HOUR_MS; t <= end; t += HOUR_TICK_STEP_MS) out.push(t)
  return out
}

/** Для короткого окна — равные деления с секундами (08:43:30, 08:53:30 …): пять, на узком графике три. */
function windowTicks(start: number, end: number, count: number) {
  return Array.from({ length: count }, (_, i) => start + ((end - start) * i) / (count - 1))
}

/** Крайняя правая подпись выравнивается к краю, иначе «16:00» обрезается границей viewBox. */
const edgeAnchor = (x: number, w: number) => (x >= w - PAD_X.r - 1 ? 'end' : 'middle')

/** Цикл в том виде, как его передаёт контроллер: время завершения и длительность. */
export interface CycleRow {
  no: number
  end: string
  duration_s: number
  produced: number
}

export interface CyclesChartProps {
  /** Границы окна по оси X (ISO): вся смена или окно вокруг эпизода. */
  start: string
  end: string
  cycles: CycleRow[]
  /** Идеальный цикл, с — горизонтальная линия-норматив. */
  ideal: number
  /** Эпизоды замедления — янтарные полосы; их средние длительности попадают в подписи оси Y. */
  episodes: Pick<Episode, 'index' | 'start' | 'end' | 'avg_duration_s'>[]
  selected?: number | null
  /** Если задан, полосы эпизодов становятся кнопками (мышь, Enter, пробел). */
  onSelect?: (index: number) => void
  /** Подпись для экранных чтецов. */
  label: string
}

/**
 * Длительность циклов по времени. Каждый цикл — горизонтальная ступенька от начала до завершения на
 * высоте своей длительности. Линия рвётся там, где циклов нет (STOP, BREAK, NO_SIGNAL): соединять
 * точки через остановку значило бы нарисовать работу, которой не было.
 */
export function CyclesChart({
  start,
  end,
  cycles,
  ideal,
  episodes,
  selected = null,
  onSelect,
  label,
}: CyclesChartProps) {
  const [svgRef, W] = useChartWidth(FALLBACK_W)
  const H = 210
  const pad = { ...PAD_X, t: 12, b: 26 }
  const x0 = ms(start)
  const x1 = ms(end)
  const short = x1 - x0 <= SHORT_WINDOW_MS
  const maxDur = Math.max(ideal, ...cycles.map((c) => c.duration_s))
  const yMin = ideal * CYCLE_Y_FLOOR
  const yMax = maxDur * CYCLE_Y_HEADROOM
  // время → x; значения за пределами окна прижимаются к краю, чтобы полосы и ступеньки не вылезали за ось
  const sx = (t: number) => pad.l + ((Math.min(Math.max(t, x0), x1) - x0) / (x1 - x0)) * (W - pad.l - pad.r)
  // секунды → y; ось SVG направлена вниз, поэтому 1 − доля
  const sy = (v: number) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (H - pad.t - pad.b)

  const path = useMemo(() => {
    let d = ''
    let prevEnd: number | null = null
    for (const c of cycles) {
      const cycleEnd = ms(c.end)
      // контроллер сообщает только завершение; начало = завершение − длительность
      const cycleStart = cycleEnd - c.duration_s * 1000
      if (cycleEnd < x0 || cycleStart > x1) continue
      const gap = prevEnd === null || Math.abs(cycleStart - prevEnd) >= CYCLE_GAP_TOLERANCE_MS
      // M начинает новый отрезок (разрыв), L продолжает линию от конца предыдущего цикла
      d += `${gap ? 'M' : 'L'}${sx(cycleStart).toFixed(1)},${sy(c.duration_s).toFixed(1)}L${sx(cycleEnd).toFixed(1)},${sy(c.duration_s).toFixed(1)}`
      prevEnd = cycleEnd
    }
    return d
    // sx и sy зависят только от start, end, ideal, cycles и ширины
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cycles, start, end, ideal, W])

  // на оси Y только значимые уровни: идеал и средние длительности эпизодов («30 с», «40 с»)
  const yTicks = Array.from(new Set([ideal, ...episodes.map((ep) => Math.round(ep.avg_duration_s))])).sort(
    (p, q) => p - q,
  )
  const xTicks = short ? windowTicks(x0, x1, W - pad.l - pad.r < NARROW_PLOT ? 3 : 5) : hourTicks(x0, x1)

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className="chart"
      role="img"
      aria-label={`${label}, идеальный цикл ${ideal} с`}
    >
      {episodes.map((ep) => (
        <rect
          key={ep.index}
          className={`episode-band${selected === ep.index ? ' selected' : ''}${onSelect ? '' : ' static'}`}
          x={sx(ms(ep.start))}
          y={pad.t}
          // минимум 2 px, чтобы короткий эпизод оставался видимым и кликабельным
          width={Math.max(2, sx(ms(ep.end)) - sx(ms(ep.start)))}
          height={H - pad.t - pad.b}
          onClick={onSelect ? () => onSelect(ep.index) : undefined}
          tabIndex={onSelect ? 0 : undefined}
          role={onSelect ? 'button' : undefined}
          aria-label={onSelect ? `Замедление ${ep.index}: ${range(ep.start, ep.end)}` : undefined}
          onKeyDown={
            onSelect
              ? (ev) => {
                  if (ev.key !== 'Enter' && ev.key !== ' ') return
                  // как у настоящей <button>: пробел не прокручивает страницу
                  ev.preventDefault()
                  onSelect(ep.index)
                }
              : undefined
          }
        />
      ))}
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="axis" />
      {yTicks.map((v) => (
        <text key={v} x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
          {v} с
        </text>
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={sy(ideal)} y2={sy(ideal)} className="ideal-line" />
      <text x={W - pad.r - 4} y={sy(ideal) + 16} textAnchor="end" className="tick">
        Идеальный цикл · {ideal} с
      </text>
      <path d={path} className="cycle-line" />
      {xTicks.map((t, i) => (
        <text
          key={t}
          x={sx(t)}
          y={H - 6}
          // крайние подписи короткого окна выравниваются внутрь, иначе обрезаются краем viewBox
          textAnchor={short && i === 0 ? 'start' : short && i === xTicks.length - 1 ? 'end' : edgeAnchor(sx(t), W)}
          className="tick"
        >
          {short ? timeSec(new Date(t).toISOString()) : time(new Date(t).toISOString())}
        </text>
      ))}
    </svg>
  )
}

const STATE_CLASS: Record<string, string> = {
  RUN: 'st-run',
  STOP: 'st-stop',
  BREAK: 'st-break',
  NO_SIGNAL: 'st-unknown',
}

/**
 * Лента состояний. Неизвестность (нет связи) отличается штриховкой и подписью, а не только цветом —
 * это требование доступности и ТЗ («нет связи» ≠ простой).
 *
 * @param highlight `record_id` интервала, который нужно выделить (остановка на экране 03).
 * @param showTimes подписать время на границах интервалов.
 * @param aligned поля как у графиков циклов и выпуска — для ленты под ними: время совпадает по вертикали.
 */
export function StateBar({
  states,
  start,
  end,
  highlight,
  showTimes = false,
  shiftScale = false,
  height = 22,
  aligned = false,
  stopLinks,
}: {
  states: StateRow[]
  start: string
  end: string
  highlight?: string
  showTimes?: boolean
  shiftScale?: boolean
  height?: number
  aligned?: boolean
  stopLinks?: ReadonlyMap<string, string>
}) {
  // id штриховки уникален для каждого экземпляра: на странице бывает несколько лент; «:» из useId недопустим в url(#…)
  const pid = useId().replace(/:/g, '')
  const [svgRef, W] = useChartWidth(FALLBACK_W)
  const pl = aligned ? PAD_X.l : 0
  const pr = aligned ? PAD_X.r : 0
  const x0 = ms(start)
  const x1 = ms(end)
  const sx = (t: number) => pl + ((Math.min(Math.max(t, x0), x1) - x0) / (x1 - x0)) * (W - pl - pr)
  const visible = states.filter((s) => ms(s.end) > x0 && ms(s.start) < x1)
  const selected = shiftScale ? visible.find((s) => s.record_id === highlight) : undefined
  const markerX = selected && (sx(ms(selected.start)) + sx(ms(selected.end))) / 2
  const markerHeight = shiftScale ? 10 : 0
  const H = height + (showTimes || shiftScale ? 18 : 0)
  return (
    <svg
      ref={svgRef}
      viewBox={`0 ${-markerHeight} ${W} ${H + markerHeight}`}
      className="statebar"
      role={stopLinks?.size ? 'group' : 'img'}
      aria-label="Ход смены по состояниям"
    >
      <defs>
        <pattern id={`hatch-${pid}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          {/* цвета штриховки — токены из CSS (components/charts.css), как у образца в легенде */}
          <rect width="6" height="6" className="hatch-bg" />
          <line x1="0" y1="0" x2="0" y2="6" className="hatch-line" strokeWidth="2" />
        </pattern>
      </defs>
      {visible.map((s) => {
        const xa = sx(ms(s.start)) + STATE_GAP
        const xb = sx(ms(s.end)) - STATE_GAP
        const label = `${STATE_TITLES[s.state] ?? s.state} ${range(s.start, s.end)}`
        const to = s.state === 'STOP' ? stopLinks?.get(s.record_id) : undefined
        const segment = (
          <rect
            key={s.record_id}
            x={xa}
            y={0}
            width={Math.max(1, xb - xa)}
            height={height}
            rx={5}
            className={`${STATE_CLASS[s.state] ?? ''}${highlight === s.record_id ? ' hl' : ''}`}
            fill={s.state === 'NO_SIGNAL' ? `url(#hatch-${pid})` : undefined}
          >
            <title>{label}</title>
          </rect>
        )
        return to ? (
          <Link key={s.record_id} to={to} aria-label={`Разобрать: ${label}`} aria-haspopup="dialog" preventScrollReset>
            {segment}
          </Link>
        ) : (
          segment
        )
      })}
      {markerX !== undefined && (
        <path className="selected-stop-marker" d={`M ${markerX - 5} -9 h 10 l -5 7 Z`}>
          <title>Выбранная остановка</title>
        </path>
      )}
      {shiftScale &&
        windowTicks(x0, x1, W < NARROW_PLOT ? 3 : 5).map((t, i, ticks) => (
          <text
            key={t}
            x={sx(t)}
            y={H - 3}
            className="tick"
            textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}
          >
            {time(new Date(t).toISOString())}
          </text>
        ))}
      {showTimes &&
        // общие границы соседних интервалов подписываются один раз
        Array.from(new Set(visible.flatMap((s) => [s.start, s.end])))
          .filter((t) => ms(t) >= x0 && ms(t) <= x1)
          .map((t, i, arr) => (
            <text
              key={t}
              x={sx(ms(t))}
              y={H - 3}
              className="tick"
              textAnchor={i === 0 ? 'start' : i === arr.length - 1 ? 'end' : 'middle'}
            >
              {time(t)}
            </text>
          ))}
    </svg>
  )
}

/** Легенда ленты состояний; «Нет связи» показывается, только если такие интервалы есть. */
export function StateLegend({
  withUnknown,
  stopsOpenDetails = false,
}: {
  withUnknown: boolean
  stopsOpenDetails?: boolean
}) {
  return (
    <div className="legend">
      <span>
        <i className="sw st-run" /> Работа
      </span>
      <span>
        <i className="sw st-stop" /> {stopsOpenDetails ? 'Остановка · открыть разбор' : 'Остановка'}
      </span>
      <span>
        <i className="sw st-break" /> Перерыв
      </span>
      {withUnknown && (
        <span>
          <i className="sw sw-hatch" /> Нет связи (неизвестно)
        </span>
      )}
    </div>
  )
}

/**
 * Накопленный произведённый объём по циклам и задание по годным (вкладка «Выпуск» экрана 01).
 * Линия включает брак: брак известен только из сводки качества и по циклам не распределяется.
 */
export function OutputChart({ analysis }: { analysis: Analysis }) {
  const [svgRef, W] = useChartWidth(FALLBACK_W)
  const H = 210
  const pad = { ...PAD_X, t: 12, b: 26 }
  const x0 = ms(analysis.context.start)
  const x1 = ms(analysis.context.end)
  const target = analysis.metrics.target_good
  const total = analysis.cycles.reduce((s, c) => s + c.produced, 0)
  // при задании 0 и без выпуска ось всё равно нужна: иначе sy() делит 0 на 0 и вся геометрия — NaN
  const yMax = Math.max(target, total, 1) * OUTPUT_Y_HEADROOM
  const sx = (t: number) => pad.l + ((t - x0) / (x1 - x0)) * (W - pad.l - pad.r)
  const sy = (v: number) => pad.t + (1 - v / yMax) * (H - pad.t - pad.b)
  // середина оси Y, округлённая до сотен, — вторая подпись рядом с нулём
  const midTick = Math.round(yMax / 2 / 100) * 100
  let acc = 0
  let d = `M${sx(x0)},${sy(0)}`
  for (const c of analysis.cycles) {
    acc += c.produced
    d += `L${sx(ms(c.end)).toFixed(1)},${sy(acc).toFixed(1)}`
  }
  return (
    <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Накопленный выпуск за смену">
      <line x1={pad.l} x2={pad.l} y1={pad.t} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="axis" />
      <line x1={pad.l} x2={W - pad.r} y1={sy(target)} y2={sy(target)} className="ideal-line" />
      <text x={pad.l + 6} y={sy(target) - 6} className="tick">
        Задание · {int(target)} годных
      </text>
      {Array.from(new Set([0, midTick])).map((v) => (
        <text key={v} x={pad.l - 8} y={sy(v) + 4} textAnchor="end" className="tick">
          {int(v)}
        </text>
      ))}
      <path d={d} className="cycle-line" />
      <text x={sx(x1) - 4} y={sy(acc) - 8} textAnchor="end" className="tick strong">
        {int(acc)} шт произведено
      </text>
      {hourTicks(x0, x1).map((t) => (
        <text key={t} x={sx(t)} y={H - 6} textAnchor={edgeAnchor(sx(t), W)} className="tick">
          {time(new Date(t).toISOString())}
        </text>
      ))}
    </svg>
  )
}
