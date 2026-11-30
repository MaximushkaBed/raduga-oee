/**
 * График «годные по сменам» (экраны 06, 07; ADR-0012): наблюдения, неполные смены, прогнозы с диапазоном,
 * факт после проверки. Главное — неизвестное (`good: null`) не рисуется как 0.
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ForecastChart, ForecastLegend } from './ForecastChart'
import { makeForecast, makeForecastView, observation, scheduleDays } from '../../test/fixtures'
import type { ForecastView } from '../../shared/types'

const days = scheduleDays(21)

function renderChart(view: Partial<ForecastView> = {}, target = 1500, highlight?: string | null) {
  return render(<ForecastChart days={days} view={makeForecastView(view)} target={target} highlight={highlight} />)
}

function points(attr: string | null) {
  return (attr ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.split(',').map(Number))
}

function expectFiniteGeometry(container: HTMLElement) {
  for (const el of container.querySelectorAll('svg, svg *')) {
    for (const attr of el.getAttributeNames())
      expect(el.getAttribute(attr), `${el.tagName}[${attr}]`).not.toMatch(/NaN|Infinity/)
  }
}

const yTicks = (container: HTMLElement) =>
  [...container.querySelectorAll('g > text.tick')].map((t) => Number((t.textContent ?? '').replace(/\s/g, '')))

describe('ForecastChart', () => {
  it('область смены показывает прогноз и диапазон, стрелки и касание открывают соседние смены', () => {
    const { container } = renderChart({
      forecasts: [makeForecast()],
      observations: [observation('D07', '2026-11-07', null, false)],
    })
    const column = (shift: string) => container.querySelector(`rect[data-shift="${shift}"]`)!
    fireEvent.pointerEnter(column('D08'))
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Прогноз 1.400 шт/)
    expect(screen.getByRole('tooltip')).toHaveTextContent(/Диапазон 1.300–1.500 шт/)
    const chart = screen.getByRole('group')
    fireEvent.keyDown(chart, { key: 'ArrowLeft' })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Неполные данные · выпуск неизвестен')
    fireEvent.keyDown(chart, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    fireEvent.pointerDown(column('D21'), { pointerType: 'touch' })
    expect(screen.getByRole('tooltip')).toHaveTextContent('Факт пока неизвестен')
    expect(screen.getByRole('tooltip')).not.toHaveTextContent('Прогноз')
  })

  it('без наблюдений и прогнозов: ось расписания, план и подпись, без линий и точек', () => {
    const { container } = renderChart()
    expect(screen.getByRole('img', { name: 'Годные изделия по сменам: наблюдения и прогноз' })).toBeInTheDocument()
    expect(screen.getByText(/^План/).textContent).toBe('План 1 500')
    expect(container.querySelector('polyline')).toBeNull()
    expect(container.querySelectorAll('circle')).toHaveLength(0)
    expect(container.querySelector('.band')).toBeNull()
    expect(screen.queryByText('Сейчас')).not.toBeInTheDocument()
    expectFiniteGeometry(container)
  })

  it('ось X — короткие даты расписания, не чаще ~6 подписей, последний день подписан', () => {
    const { container } = renderChart()
    const labels = [...container.querySelectorAll('svg > text.tick')]
      .map((t) => t.textContent ?? '')
      .filter((t) => /^\d+ [а-я]+$/.test(t))
    expect(labels).toEqual(['1 ноя', '5 ноя', '9 ноя', '13 ноя', '17 ноя', '21 ноя'])
  })

  it('линия наблюдений соединяет только полные смены; неполные — отдельные точки другого вида', () => {
    const observations = [
      observation('D01', '2026-11-01', 1400),
      observation('D02', '2026-11-02', 1420),
      observation('D03', '2026-11-03', 900, false),
      observation('D04', '2026-11-04', 1450),
    ]
    const { container } = renderChart({ observations })
    const line = points(container.querySelector('polyline.obs')!.getAttribute('points'))
    expect(line).toHaveLength(3)
    expect(container.querySelectorAll('circle.obs-dot')).toHaveLength(3)
    const partial = container.querySelectorAll('circle.obs-partial')
    expect(partial).toHaveLength(1)
    // неполная точка не лежит на линии наблюдений
    const px = Number(partial[0].getAttribute('cx'))
    expect(line.map(([x]) => x)).not.toContain(px)
    expect(partial[0].querySelector('title')).toHaveTextContent(
      'D03: 900 годных (только наблюдаемая часть — неполные данные)',
    )
  })

  it('good = null не рисуется — ни точкой, ни в линии, ни нулём на оси Y', () => {
    const observations = [
      observation('D01', '2026-11-01', 1400),
      observation('D02', '2026-11-02', null, false),
      observation('D03', '2026-11-03', null),
      observation('D04', '2026-11-04', 1450),
    ]
    const { container } = renderChart({ observations })
    expect(container.querySelectorAll('circle')).toHaveLength(2)
    expect(points(container.querySelector('polyline.obs')!.getAttribute('points'))).toHaveLength(2)
    // если бы null стал 0, ось Y растянулась бы до нуля
    expect(Math.min(...yTicks(container))).toBeGreaterThan(1000)
    for (const t of container.querySelectorAll('title')) expect(t.textContent).not.toMatch(/D02|D03|—/)
    expectFiniteGeometry(container)
  })

  it('одна полная смена — точка без линии', () => {
    const { container } = renderChart({ observations: [observation('D01', '2026-11-01', 1400)] })
    expect(container.querySelector('polyline')).toBeNull()
    expect(container.querySelectorAll('circle.obs-dot')).toHaveLength(1)
  })

  it('«Сейчас» — у последней наступившей смены', () => {
    const observations = [observation('D01', '2026-11-01', 1400), observation('D02', '2026-11-02', 1410)]
    const { container } = renderChart({ observations })
    expect(screen.getByText('Сейчас')).toBeInTheDocument()
    const nowX = Number(container.querySelector('line.now')!.getAttribute('x1'))
    const d02 = container.querySelectorAll('circle.obs-dot')[1]
    expect(nowX).toBe(Number(d02.getAttribute('cx')))
  })

  it('ось Y охватывает задание, наблюдения и диапазоны прогнозов', () => {
    const { container } = renderChart({
      observations: [observation('D01', '2026-11-01', 1400)],
      forecasts: [makeForecast({ range_low: 1100, range_high: 1700 })],
    })
    const ticks = yTicks(container)
    expect(Math.min(...ticks)).toBeLessThanOrEqual(1100)
    expect(Math.max(...ticks)).toBeGreaterThanOrEqual(1700)
    expect(ticks).toHaveLength(6)
  })

  it('один прогноз — диапазон узкой полосой (rect), точка прогноза и отрезок диапазона', () => {
    const { container } = renderChart({ forecasts: [makeForecast()] })
    expect(container.querySelector('rect.band')).not.toBeNull()
    expect(container.querySelector('polygon')).toBeNull()
    const dot = container.querySelector('circle.fc-dot')!
    expect(dot.getAttribute('r')).toBe('5')
    expect(dot.querySelector('title')!.textContent).toBe('Прогноз D08: 1 400 (1 300–1 500)')
    const tick = container.querySelector('line.range-tick')!
    // верх диапазона выше низа (ось SVG вниз)
    expect(Number(tick.getAttribute('y1'))).toBeLessThan(Number(tick.getAttribute('y2')))
  })

  it('несколько прогнозов — одна полоса-многоугольник: верхние границы туда, нижние обратно', () => {
    const forecasts = [
      makeForecast({ id: 'f2', target_shift: 'D09', range_low: 1310, range_high: 1510 }),
      makeForecast({ id: 'f1', target_shift: 'D08', range_low: 1300, range_high: 1500 }),
      makeForecast({ id: 'f3', target_shift: 'D10', range_low: 1320, range_high: 1520 }),
    ]
    const { container } = renderChart({ forecasts })
    expect(container.querySelector('rect.band')).toBeNull()
    const pts = points(container.querySelector('polygon.band')!.getAttribute('points'))
    expect(pts).toHaveLength(6)
    const xs = pts.map(([x]) => x)
    // слева направо по целевым сменам (D08, D09, D10), затем обратно
    expect(xs.slice(0, 3)).toEqual([...xs.slice(0, 3)].sort((a, b) => a - b))
    expect(xs.slice(3)).toEqual([...xs.slice(0, 3)].reverse())
    // верхняя кромка выше нижней в каждой точке
    for (let i = 0; i < 3; i++) expect(pts[i][1]).toBeLessThan(pts[5 - i][1])
  })

  it('выделенный прогноз крупнее и с классом hl', () => {
    const forecasts = [makeForecast({ id: 'f1' }), makeForecast({ id: 'f2', target_shift: 'D09' })]
    const { container } = renderChart({ forecasts }, 1500, 'f2')
    const dots = container.querySelectorAll('circle.fc-dot')
    expect(dots[0]).not.toHaveClass('hl')
    expect(dots[1]).toHaveClass('hl')
    expect(dots[1].getAttribute('r')).toBe('7')
  })

  it('факт показывается только после проверки и только если он известен', () => {
    const forecasts = [
      makeForecast({
        id: 'ok',
        target_shift: 'D08',
        evaluation: {
          status: 'evaluated',
          actual_good: 1450,
          abs_error: 50,
          in_range: true,
          reason: null,
          evaluated_at: '',
        },
      }),
      makeForecast({
        id: 'deferred',
        target_shift: 'D09',
        evaluation: {
          status: 'deferred',
          actual_good: null,
          abs_error: null,
          in_range: null,
          reason: 'нет связи',
          evaluated_at: '',
        },
      }),
      makeForecast({
        id: 'unknown',
        target_shift: 'D10',
        evaluation: {
          status: 'evaluated',
          actual_good: null,
          abs_error: null,
          in_range: null,
          reason: null,
          evaluated_at: '',
        },
      }),
      makeForecast({ id: 'pending', target_shift: 'D11', evaluation: null }),
    ]
    const { container } = renderChart({ forecasts })
    const facts = container.querySelectorAll('circle.fact-dot')
    expect(facts).toHaveLength(1)
    expect(facts[0].querySelector('title')!.textContent).toBe('Факт D08: 1 450')
  })

  it('короткое расписание (1 день) не делит на ноль', () => {
    const { container } = render(
      <ForecastChart
        days={scheduleDays(1)}
        view={makeForecastView({ observations: [observation('D01', '2026-11-01', 1400)] })}
        target={1500}
      />,
    )
    expectFiniteGeometry(container)
  })

  // при lo = hi шаг подписей оси Y был бы нулевым — бесконечный цикл; теперь размах оси не меньше сотни
  it('задание 0 без наблюдений и прогнозов — график рисуется, а не зависает', () => {
    const { container } = renderChart({}, 0)
    expect(yTicks(container)).toEqual([0, 20, 40, 60, 80, 100])
    expectFiniteGeometry(container)
  })

  it('все значения равны нулю — тоже конечная ось', () => {
    const { container } = renderChart({ observations: [observation('D01', '2026-11-01', 0)] }, 0)
    expect(yTicks(container)).toHaveLength(6)
    expectFiniteGeometry(container)
  })
})

describe('ForecastLegend', () => {
  it('подписывает все виды отметок словами', () => {
    render(<ForecastLegend />)
    for (const text of [
      'Наблюдения (полные смены)',
      'Прогноз',
      'Диапазон по разбросу истории',
      'Факт после проверки',
      'Неполная смена',
    ])
      expect(screen.getByText(text)).toBeInTheDocument()
  })
})
