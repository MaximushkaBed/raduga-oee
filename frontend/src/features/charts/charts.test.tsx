/**
 * Графики смены на SVG (ADR-0012), проверка через DOM: где рвётся линия циклов, как показано «нет связи»,
 * кликабельность эпизодов, устойчивость к пустым данным. Снимков нет — проверяются правила.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CyclesChart, OutputChart, StateBar, StateLegend, type CyclesChartProps } from './charts'
import {
  at,
  cycle,
  cycleRun,
  makeAnalysis,
  makeEpisode,
  makeMetrics,
  SHIFT_END,
  SHIFT_START,
  state,
} from '../../test/fixtures'

type Point = [number, number]

/** Неразрывный пробел — разделитель тысяч в ru-RU. */
const NBSP = String.fromCharCode(0xa0)

/** `d` пути → отрезки (каждый начинается с M) → точки. */
function segments(d: string): Point[][] {
  return d
    .split('M')
    .filter(Boolean)
    .map((seg) => seg.split('L').map((p) => p.split(',').map(Number) as Point))
}

function cyclePath(container: HTMLElement) {
  const path = container.querySelector('path.cycle-line')
  expect(path).not.toBeNull()
  return path!.getAttribute('d') ?? ''
}

/** Ни один атрибут SVG не содержит NaN/Infinity — иначе браузер молча не нарисует фигуру. */
function expectFiniteGeometry(container: HTMLElement) {
  for (const el of container.querySelectorAll('svg *, svg')) {
    for (const attr of el.getAttributeNames()) {
      expect(el.getAttribute(attr), `${el.tagName}[${attr}]`).not.toMatch(/NaN|Infinity/)
    }
  }
}

// геометрия CyclesChart без ResizeObserver (jsdom): запасной viewBox 820 × 210, поля слева 52 и справа 12
const W = 820
const PAD_L = 52
const PAD_R = 12
const sxShift = (iso: string) =>
  PAD_L + ((new Date(iso).getTime() - new Date(SHIFT_START).getTime()) / (8 * 3_600_000)) * (W - PAD_L - PAD_R)

function renderCycles(overrides: Partial<CyclesChartProps> = {}) {
  const props: CyclesChartProps = {
    start: SHIFT_START,
    end: SHIFT_END,
    cycles: cycleRun(1, at('08:00:30'), 4, 30),
    ideal: 30,
    episodes: [],
    label: 'Длительность циклов смены S01',
    ...overrides,
  }
  return render(<CyclesChart {...props} />)
}

describe('CyclesChart: линия циклов', () => {
  it('смежные циклы — один непрерывный отрезок, по две точки (начало и конец) на цикл', () => {
    const { container } = renderCycles()
    const segs = segments(cyclePath(container))
    expect(segs).toHaveLength(1)
    expect(segs[0]).toHaveLength(8)
  })

  it('каждый цикл — горизонтальная ступенька от начала до завершения на высоте длительности', () => {
    const cycles = [cycle(1, at('08:00:30'), 30), cycle(2, at('08:01:10'), 40), cycle(3, at('08:01:40'), 30)]
    const { container } = renderCycles({ cycles })
    const [pts] = segments(cyclePath(container))
    for (let i = 0; i < pts.length; i += 2) expect(pts[i][1]).toBe(pts[i + 1][1])
    // начало ступеньки = завершение − длительность
    expect(pts[0][0]).toBeCloseTo(sxShift(at('08:00:00')), 0)
    expect(pts[1][0]).toBeCloseTo(sxShift(at('08:00:30')), 0)
    // более долгий цикл выше (ось SVG направлена вниз)
    expect(pts[2][1]).toBeLessThan(pts[0][1])
    // стык циклов — вертикальный переход в той же точке времени
    expect(pts[2][0]).toBe(pts[1][0])
  })

  it('остановка между циклами рвёт линию: через STOP не проведено ни одной точки (D10)', () => {
    const cycles = [...cycleRun(1, at('09:39:00'), 3, 30), ...cycleRun(4, at('10:10:30'), 2, 30)]
    const { container } = renderCycles({ cycles })
    const segs = segments(cyclePath(container))
    expect(segs).toHaveLength(2)
    const stopA = sxShift(at('09:40:00'))
    const stopB = sxShift(at('10:10:00'))
    expect(segs[0].at(-1)![0]).toBeCloseTo(stopA, 0)
    expect(segs[1][0][0]).toBeCloseTo(stopB, 0)
    for (const [x] of segs.flat()) expect(x <= stopA + 0.1 || x >= stopB - 0.1).toBe(true)
  })

  it('STOP, BREAK и NO_SIGNAL — каждый разрыв даёт новый отрезок (D10)', () => {
    const cycles = [
      ...cycleRun(1, at('08:00:30'), 2, 30), // работа до 08:01
      // STOP 08:01–08:31
      ...cycleRun(3, at('08:31:30'), 2, 30), // до 08:32
      // BREAK 08:32–09:00
      ...cycleRun(5, at('09:00:30'), 2, 30), // до 09:01
      // NO_SIGNAL 09:01–10:41: циклов нет, значит и линии нет
      ...cycleRun(7, at('10:41:30'), 2, 30),
    ]
    const { container } = renderCycles({ cycles })
    expect(segments(cyclePath(container))).toHaveLength(4)
  })

  it('допуск стыка 1 с: опоздание 0,5 с не рвёт линию, 1,5 с — рвёт', () => {
    const glued = [cycle(1, at('08:00:30'), 30), { ...cycle(2, at('08:01:00'), 29.5) }]
    expect(segments(cyclePath(renderCycles({ cycles: glued }).container))).toHaveLength(1)

    const broken = [cycle(1, at('08:00:30'), 30), { ...cycle(2, at('08:01:00'), 28.5) }]
    expect(segments(cyclePath(renderCycles({ cycles: broken }).container))).toHaveLength(2)
  })

  it('ровно 1 с — уже разрыв, как у сервера (`>= CONTIGUITY_TOLERANCE_S`)', () => {
    const edge = [cycle(1, at('08:00:30'), 30), { ...cycle(2, at('08:01:00'), 29) }]
    expect(segments(cyclePath(renderCycles({ cycles: edge }).container))).toHaveLength(2)
  })

  it('циклы вне окна не рисуются, пересекающие край — прижимаются к оси', () => {
    const cycles = [
      cycle(1, at('07:00:00'), 30), // целиком до начала окна
      cycle(2, at('08:00:10'), 30), // начался до окна
      cycle(3, at('16:30:00'), 30), // целиком после окна
    ]
    const { container } = renderCycles({ cycles })
    const segs = segments(cyclePath(container))
    expect(segs).toHaveLength(1)
    expect(segs[0][0][0]).toBe(PAD_L)
    for (const [x] of segs.flat()) {
      expect(x).toBeGreaterThanOrEqual(PAD_L)
      expect(x).toBeLessThanOrEqual(W - PAD_R)
    }
  })

  it('пустые данные: линии нет, график и подписи рисуются без NaN', () => {
    const { container } = renderCycles({ cycles: [] })
    expect(cyclePath(container)).toBe('')
    expect(screen.getByRole('img')).toHaveAccessibleName('Длительность циклов смены S01, идеальный цикл 30 с')
    expect(screen.getByText('Идеальный цикл · 30 с')).toBeInTheDocument()
    expectFiniteGeometry(container)
  })

  it('без циклов в окне (только остановка) — тоже нет выдуманной линии', () => {
    const { container } = renderCycles({
      start: at('09:40:00'),
      end: at('10:10:00'),
      cycles: cycleRun(1, at('08:00:30'), 3, 30),
    })
    expect(cyclePath(container)).toBe('')
    expectFiniteGeometry(container)
  })
})

describe('CyclesChart: оси', () => {
  it('ось Y — идеал и средние длительности эпизодов, без повторов', () => {
    renderCycles({
      episodes: [makeEpisode({ index: 1, avg_duration_s: 40.2 }), makeEpisode({ index: 2, avg_duration_s: 30.3 })],
    })
    const svg = screen.getByRole('img')
    const yTicks = [...svg.querySelectorAll('text.tick')]
      .map((t) => t.textContent)
      .filter((t) => /^\d+ с$/.test(t ?? ''))
    expect(yTicks).toEqual(['30 с', '40 с'])
  })

  it('полная смена — подписи каждые 2 часа по местному времени', () => {
    renderCycles()
    const labels = [...screen.getByRole('img').querySelectorAll('text.tick')].map((t) => t.textContent)
    expect(labels).toEqual(expect.arrayContaining(['08:00', '10:00', '12:00', '14:00', '16:00']))
    expect(labels).not.toContain('09:00')
  })

  it('короткое окно (экраны 03, 04) — пять делений с секундами', () => {
    renderCycles({ start: at('08:43:30'), end: at('09:23:30'), cycles: [] })
    const labels = [...screen.getByRole('img').querySelectorAll('text.tick')]
      .map((t) => t.textContent ?? '')
      .filter((t) => /^\d\d:\d\d:\d\d$/.test(t))
    expect(labels).toEqual(['08:43:30', '08:53:30', '09:03:30', '09:13:30', '09:23:30'])
  })
})

describe('CyclesChart: эпизоды замедления', () => {
  const episodes = [
    makeEpisode({ index: 1, start: at('08:30:00'), end: at('09:10:00') }),
    makeEpisode({ index: 2, start: at('13:00:00'), end: at('13:20:00') }),
  ]

  it('с onSelect полосы — кнопки с подписью «Замедление N: время»', () => {
    renderCycles({ episodes, onSelect: () => {} })
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Замедление 1: 08:30–09:10' })).toHaveAttribute('tabindex', '0')
    expect(screen.getByRole('button', { name: 'Замедление 2: 13:00–13:20' })).toBeInTheDocument()
  })

  it('клик по полосе выбирает эпизод', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    renderCycles({ episodes, onSelect })
    await user.click(screen.getByRole('button', { name: /Замедление 2/ }))
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  it('с клавиатуры: Tab до полосы, затем Enter или пробел', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    renderCycles({ episodes, onSelect })
    await user.tab()
    expect(screen.getByRole('button', { name: /Замедление 1/ })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenLastCalledWith(1)
    await user.tab()
    await user.keyboard(' ')
    expect(onSelect).toHaveBeenLastCalledWith(2)
    expect(onSelect).toHaveBeenCalledTimes(2)
  })

  it('другие клавиши эпизод не выбирают', () => {
    const onSelect = vi.fn()
    renderCycles({ episodes, onSelect })
    fireEvent.keyDown(screen.getByRole('button', { name: /Замедление 1/ }), { key: 'a' })
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('выбранный эпизод выделен классом selected', () => {
    const { container } = renderCycles({ episodes, onSelect: () => {}, selected: 2 })
    const bands = container.querySelectorAll('rect.episode-band')
    expect(bands[0]).not.toHaveClass('selected')
    expect(bands[1]).toHaveClass('selected')
  })

  it('без onSelect полосы — только подсветка: не кнопки и не в порядке фокуса', () => {
    const { container } = renderCycles({ episodes })
    expect(screen.queryAllByRole('button')).toHaveLength(0)
    const bands = container.querySelectorAll('rect.episode-band')
    expect(bands).toHaveLength(2)
    for (const b of bands) {
      expect(b).toHaveClass('static')
      expect(b).not.toHaveAttribute('tabindex')
    }
  })

  it('короткий эпизод остаётся видимым: ширина не меньше 2', () => {
    const { container } = renderCycles({
      episodes: [makeEpisode({ index: 1, start: at('08:30:00'), end: at('08:30:01') })],
      onSelect: () => {},
    })
    expect(Number(container.querySelector('rect.episode-band')!.getAttribute('width'))).toBe(2)
  })

  it('пробел на полосе эпизода не прокручивает страницу (preventDefault, как у <button>)', () => {
    renderCycles({ episodes, onSelect: () => {} })
    const notCancelled = fireEvent.keyDown(screen.getByRole('button', { name: /Замедление 1/ }), { key: ' ' })
    expect(notCancelled).toBe(false)
  })
})

describe('StateBar: лента состояний', () => {
  const states = [
    state('r1', 'RUN', SHIFT_START, at('09:40:00')),
    state('r2', 'STOP', at('09:40:00'), at('10:10:00')),
    state('r3', 'NO_SIGNAL', at('10:10:00'), at('11:50:00')),
    state('r4', 'BREAK', at('11:50:00'), at('12:20:00')),
    state('r5', 'RUN', at('12:20:00'), SHIFT_END),
  ]

  it('у ленты есть подпись для экранных чтецов', () => {
    render(<StateBar states={states} start={SHIFT_START} end={SHIFT_END} />)
    expect(screen.getByRole('img', { name: 'Ход смены по состояниям' })).toBeInTheDocument()
  })

  it('по прямоугольнику на интервал, класс — по состоянию', () => {
    const { container } = render(<StateBar states={states} start={SHIFT_START} end={SHIFT_END} />)
    const rects = container.querySelectorAll('svg > rect')
    expect([...rects].map((r) => r.getAttribute('class'))).toEqual([
      'st-run',
      'st-stop',
      'st-unknown',
      'st-break',
      'st-run',
    ])
  })

  it('«нет связи» — штриховка (pattern), а не только цвет', () => {
    const { container } = render(<StateBar states={states} start={SHIFT_START} end={SHIFT_END} />)
    const unknown = container.querySelector('rect.st-unknown')!
    const fill = unknown.getAttribute('fill')
    expect(fill).toMatch(/^url\(#hatch-[^:)]+\)$/)
    const id = fill!.slice(5, -1)
    const pattern = container.querySelector(`pattern#${CSS.escape(id)}`)
    expect(pattern).not.toBeNull()
    // в штриховке есть линии — это узор, а не сплошная заливка
    expect(pattern!.querySelector('line')).not.toBeNull()
    // у простоя и перерыва своя заливка из CSS, штриховки нет
    for (const r of container.querySelectorAll('rect.st-stop, rect.st-break, rect.st-run'))
      expect(r).not.toHaveAttribute('fill')
  })

  it('каждый интервал подписан текстом: «Нет связи» отличается от «Остановка» словами', () => {
    const { container } = render(<StateBar states={states} start={SHIFT_START} end={SHIFT_END} />)
    const titles = [...container.querySelectorAll('rect > title')].map((t) => t.textContent)
    expect(titles).toEqual([
      'Работа 08:00–09:40',
      'Остановка 09:40–10:10',
      'Нет связи 10:10–11:50',
      'Перерыв 11:50–12:20',
      'Работа 12:20–16:00',
    ])
  })

  it('неизвестное состояние подписывается своим кодом и не ломает ленту', () => {
    const { container } = render(
      <StateBar states={[state('x', 'MAINTENANCE', SHIFT_START, SHIFT_END)]} start={SHIFT_START} end={SHIFT_END} />,
    )
    expect(container.querySelector('rect > title')).toHaveTextContent('MAINTENANCE 08:00–16:00')
  })

  it('две ленты на странице — у каждой своя штриховка, id без «:»', () => {
    const { container } = render(
      <>
        <StateBar states={states} start={SHIFT_START} end={SHIFT_END} />
        <StateBar states={states} start={SHIFT_START} end={SHIFT_END} />
      </>,
    )
    const ids = [...container.querySelectorAll('pattern')].map((p) => p.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
    for (const id of ids) expect(id).not.toContain(':')
    const fills = [...container.querySelectorAll('rect.st-unknown')].map((r) => r.getAttribute('fill'))
    expect(fills).toEqual(ids.map((id) => `url(#${id})`))
  })

  it('интервалы вне окна не рисуются, пересекающие край — обрезаются по окну', () => {
    const { container } = render(<StateBar states={states} start={at('09:30:00')} end={at('10:30:00')} />)
    const rects = [...container.querySelectorAll('svg > rect')]
    expect(rects.map((r) => r.getAttribute('class'))).toEqual(['st-run', 'st-stop', 'st-unknown'])
    for (const r of rects) {
      const x = Number(r.getAttribute('x'))
      const w = Number(r.getAttribute('width'))
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(W)
    }
  })

  it('highlight выделяет нужный интервал', () => {
    const { container } = render(<StateBar states={states} start={SHIFT_START} end={SHIFT_END} highlight="r2" />)
    expect(container.querySelectorAll('rect.hl')).toHaveLength(1)
    expect(container.querySelector('rect.hl')).toHaveClass('st-stop')
  })

  it('showTimes: общая граница соседних интервалов подписана один раз', () => {
    const { container } = render(
      <StateBar states={states.slice(0, 3)} start={SHIFT_START} end={at('11:50:00')} showTimes />,
    )
    const labels = [...container.querySelectorAll('text.tick')].map((t) => t.textContent)
    expect(labels).toEqual(['08:00', '09:40', '10:10', '11:50'])
  })

  it('пустой список состояний — пустая лента без ошибок', () => {
    const { container } = render(<StateBar states={[]} start={SHIFT_START} end={SHIFT_END} showTimes />)
    expect(container.querySelectorAll('svg > rect')).toHaveLength(0)
    expectFiniteGeometry(container)
  })
})

describe('StateLegend', () => {
  it('«Нет связи (неизвестно)» — только если такие интервалы есть, и с образцом штриховки', () => {
    const { rerender } = render(<StateLegend withUnknown={false} />)
    expect(screen.queryByText(/Нет связи/)).not.toBeInTheDocument()
    expect(screen.getByText(/Остановка/)).toBeInTheDocument()
    rerender(<StateLegend withUnknown />)
    const item = screen.getByText(/Нет связи \(неизвестно\)/)
    expect(item.querySelector('i.sw-hatch')).not.toBeNull()
  })
})

describe('OutputChart: накопленный выпуск', () => {
  it('линия не убывает и заканчивается суммой произведённого', () => {
    const a = makeAnalysis()
    const { container } = render(<OutputChart analysis={a} />)
    const [pts] = segments(cyclePath(container))
    expect(pts).toHaveLength(a.cycles.length + 1)
    for (let i = 1; i < pts.length; i++) {
      expect(pts[i][0]).toBeGreaterThanOrEqual(pts[i - 1][0])
      expect(pts[i][1]).toBeLessThanOrEqual(pts[i - 1][1])
    }
    expect(screen.getByText('16 шт произведено')).toBeInTheDocument()
  })

  it('задание подписано с разделителем тысяч', () => {
    render(<OutputChart analysis={makeAnalysis({ metrics: makeMetrics({ target_good: 1500 }) })} />)
    // getByText схлопывает пробелы, поэтому неразрывный пробел проверяется по textContent
    expect(screen.getByText(/^Задание ·/).textContent).toBe(`Задание · 1${NBSP}500 годных`)
    expect(screen.getByRole('img', { name: 'Накопленный выпуск за смену' })).toBeInTheDocument()
  })

  it('смена без циклов: «0 шт произведено», геометрия без NaN', () => {
    const { container } = render(<OutputChart analysis={makeAnalysis({ cycles: [] })} />)
    expect(screen.getByText('0 шт произведено')).toBeInTheDocument()
    expectFiniteGeometry(container)
  })

  // при yMax = 0 sy() делил бы 0 на 0, а подписи оси получали бы одинаковый key
  it('задание 0 и нет циклов — геометрия без NaN, подпись оси одна', () => {
    const { container } = render(
      <OutputChart analysis={makeAnalysis({ cycles: [], metrics: makeMetrics({ target_good: 0 }) })} />,
    )
    expectFiniteGeometry(container)
    expect(screen.getAllByText('0', { selector: 'text' })).toHaveLength(1)
  })
})

describe('Графики: ширина по факту и выравнивание ленты', () => {
  /** jsdom не знает ни ResizeObserver, ни раскладки: подставляем их, чтобы график «оказался» нужной ширины. */
  function withWidth(px: number) {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    )
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: px } as DOMRect)
  }
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('узкий график: viewBox по фактической ширине (подписи не ужимаются), у короткого окна три подписи', () => {
    withWidth(360)
    renderCycles({ start: at('08:43:30'), end: at('09:23:30'), cycles: [] })
    const svg = screen.getByRole('img')
    expect(svg).toHaveAttribute('viewBox', '0 0 360 210')
    const labels = [...svg.querySelectorAll('text.tick')]
      .map((t) => t.textContent ?? '')
      .filter((t) => /^\d\d:\d\d:\d\d$/.test(t))
    expect(labels).toEqual(['08:43:30', '09:03:30', '09:23:30'])
  })

  it('лента с aligned начинается и кончается на тех же x, что ось графика циклов', () => {
    const { container } = render(
      <>
        <CyclesChart start={SHIFT_START} end={SHIFT_END} cycles={[]} ideal={30} episodes={[]} label="Смена" />
        <StateBar states={[state('r', 'RUN', SHIFT_START, SHIFT_END)]} start={SHIFT_START} end={SHIFT_END} aligned />
      </>,
    )
    const rect = container.querySelector('svg.statebar rect.st-run')!
    const x = Number(rect.getAttribute('x'))
    const right = x + Number(rect.getAttribute('width'))
    // 1,5 — зазор между интервалами ленты (STATE_GAP)
    expect(x).toBeCloseTo(PAD_L + 1.5, 5)
    expect(right).toBeCloseTo(W - PAD_R - 1.5, 5)
  })

  it('крайняя подпись «16:00» выровнена к правому краю и не обрезается', () => {
    renderCycles()
    const last = [...screen.getByRole('img').querySelectorAll('text.tick')].find((t) => t.textContent === '16:00')
    expect(last).toHaveAttribute('text-anchor', 'end')
  })
})
