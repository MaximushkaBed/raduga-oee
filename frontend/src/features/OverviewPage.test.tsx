/**
 * Экран 01 «Обзор смены» — `/shifts/:shiftId`. Правила экрана:
 * - числа берутся с сервера, неизвестное — «—», а не 0 (D08, D13);
 * - идущая смена без SSE (в jsdom его нет) перечитывается каждые 2 с, импортированная ждёт фонового разбора (ADR-0014);
 * - вкладка и эпизод живут в адресе; янтарный участок ведёт на 04, строка остановки — на 03;
 * - объект вне области — общий текст 404 (ADR-0007).
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, sequence, type MockHandler } from '../test/test-utils'
import { at, makeAnalysis, makeEpisode, makeMetrics, state } from '../test/fixtures'
import { makeAssessment, makeDecision, makeEventDetail, makeEventRow, runningAssessment } from '../test/data/events'
import { makeShift } from '../test/data/shifts'
import type { Analysis } from '../shared/types'

const ORG = '/api/v1/organizations/demo'
const ANALYSIS = `GET ${ORG}/shifts/shift-s01/analysis`

const s01 = (overrides: Partial<Analysis> = {}) =>
  makeAnalysis({
    episodes: [makeEpisode({ index: 1 }), makeEpisode({ index: 2, start: at('13:00:00'), end: at('13:20:00') })],
    events: [
      makeEventRow({
        id: 'S01-D0',
        assessment: makeAssessment(),
        decision: makeDecision(),
        review_status: 'confirmed',
      }),
      makeEventRow({ id: 'S01-D1', start: at('14:00:00'), end: at('14:20:00'), duration_seconds: 1200 }),
    ],
    metrics: makeMetrics({
      losses: { max_units: 1800, stops_units: 200, slowdown_units: 160, scrap_units: 72, total_units: 432 },
    }),
    downtime_by_category_seconds: { failure: 1800, pending: 1200, total: 3000 },
    ...overrides,
  })

/** S10: 100 минут без связи — полный OEE и выполнение неизвестны (D08). */
const s10 = () =>
  makeAnalysis({
    context: { ...makeAnalysis().context, shift: 'S10', shift_id: 'shift-s01' },
    observed_period: { oee: 0.787714, observed_seconds: 21000 },
    states: [
      state('st-1', 'RUN', at('08:00:00'), at('10:00:00')),
      state('st-2', 'NO_SIGNAL', at('10:00:00'), at('11:40:00')),
      state('st-3', 'RUN', at('11:40:00'), at('16:00:00')),
    ],
    episodes: [],
    metrics: makeMetrics({
      complete: false,
      incomplete_reasons: ['no_signal'],
      no_signal_seconds: 6000,
      coverage: 0.7777777,
      good: 2757,
      rejected: null,
      produced: 2900,
      oee: null,
      fulfillment: null,
      performance: null,
      quality: null,
      shortfall: null,
      quality_scope: 'observed_cycles_only',
      losses: null,
    }),
  })

function renderOverview(route = '/shifts/shift-s01?source=training-01', analysis: MockHandler = reply(s01())) {
  const user = userEvent.setup()
  const view = renderApp(route, {
    caps: makeCaps(['production.read'], { sources: [{ slug: 'training-01', title: 'Учебный набор', kind: 'import' }] }),
    routes: {
      [ANALYSIS]: analysis,
      [`GET ${ORG}/shifts`]: reply({
        data: [makeShift(), makeShift({ id: 'shift-s02', external_id: 'S02', date: '2026-11-02' })],
      }),
    },
  })
  return { user, ...view }
}

// заголовок экрана одной смены — «Смена S01 · TPA-01»; у неполных смен в фикстурах другие номер и станок
const loaded = () => screen.findByRole('heading', { level: 1, name: /^Смена S\d+ · / })
const kpi = (label: string) => screen.getByText(label, { selector: '.kpi-label' }).closest('.kpi') as HTMLElement
const location = () => screen.getByTestId('location')

it.each([
  { reason: 'insufficient_cycles' as const, count: 0, text: 'Для сравнения режимов пока мало наблюдений.' },
  { reason: 'indistinct_modes' as const, count: 65, text: 'Два различимых режима выделить не удалось.' },
])('вкладка циклов поясняет отсутствие различимых режимов ($reason)', async ({ reason, count, text }) => {
  renderOverview(
    undefined,
    reply(
      s01({
        cycle_modes: { method: 'kmeans_1d_v1', status: 'unavailable', sample_size: count, reason },
      }),
    ),
  )
  const modes = await screen.findByRole('region', { name: 'Режимы работы по длительности цикла' })
  expect(modes).toHaveTextContent(text)
  expect(modes).toHaveTextContent(`Завершённых циклов в RUN — ${count}.`)
  expect(within(modes).queryByText('Быстрый режим')).not.toBeInTheDocument()
})

it('итог для учёта показывает подтверждённые и неразобранные минуты отдельно от статуса обмена', async () => {
  renderOverview(
    undefined,
    reply(
      s01({
        accounting: {
          readiness: 'needs_review',
          exchange_status: 'not_connected',
          pending_events: 1,
          downtime_by_category_seconds: { failure: 1800, pending: 1200, total: 3000 },
        },
      }),
    ),
  )
  const block = await screen.findByRole('region', { name: 'Итог для учёта' })
  expect(block).toHaveTextContent('Поломка30 мин')
  expect(block).toHaveTextContent('На проверке20 мин')
  expect(block).toHaveTextContent('Обмен с 1С не подключён')
  expect(block).not.toHaveTextContent('Принято в 1С')
})

it('подпись «Принято в 1С» требует квитанцию со временем и номером из ответа сервера', async () => {
  renderOverview(
    undefined,
    reply(
      s01({
        accounting: {
          readiness: 'ready',
          exchange_status: 'accepted',
          pending_events: 0,
          downtime_by_category_seconds: { failure: 3000, pending: 0, total: 3000 },
          receipt: { reference: 'ТЕСТ-42', accepted_at: '2026-11-01T11:20:00Z' },
        },
      }),
    ),
  )
  const block = await screen.findByRole('region', { name: 'Итог для учёта' })
  expect(block).toHaveTextContent('Готово к передаче')
  expect(block).toHaveTextContent('Принято в 1С')
  expect(block).toHaveTextContent('ТЕСТ-42')
})

describe('OverviewPage: показатели полной смены (D02, D03)', () => {
  it('заголовок, статус и изделие; четыре карточки с числами сервера', async () => {
    renderOverview()
    expect(await loaded()).toHaveTextContent('Смена S01 · TPA-01')
    expect(screen.getByText(/Обзор смены · завершена · Крышка 38 мм/)).toBeInTheDocument()
    expect(kpi('Выполнение задания')).toHaveTextContent(`91,2%План 1 500 шт`)
    expect(kpi('Годные изделия')).toHaveTextContent(`1 368Недовыпуск 132 шт`)
    expect(kpi('OEE')).toHaveTextContent('76%88,9% × 90% × 95%')
    expect(kpi('Брак')).toHaveTextContent('72 шт5% выпуска')
  })

  it('карточка OEE раскрывает формулу с подставленными числами', async () => {
    const { user } = renderOverview()
    await loaded()
    const btn = within(kpi('OEE')).getByRole('button')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    await user.click(btn)
    const formula = screen.getByRole('region', { name: 'Расчёт OEE' })
    expect(formula).toHaveTextContent('время работы / плановое время = 400 мин / 450 мин = 88,9%')
    expect(formula).toHaveTextContent(`= 1 368 / 1 440 = 95,0%`)
    expect(formula).toHaveTextContent('(цикл 30 с, гнёзд 2)')
    await user.click(btn)
    expect(screen.queryByRole('region', { name: 'Расчёт OEE' })).not.toBeInTheDocument()
  })

  it('структура потерь в штуках и полоса с подписью', async () => {
    renderOverview()
    await loaded()
    expect(screen.getByRole('img', { name: 'Остановки 200, замедления 160, брак 72 шт' })).toBeInTheDocument()
    expect(screen.getByText(`К максимуму 1 800 шт`)).toBeInTheDocument()
    expect(screen.getByText('Всего').nextElementSibling).toHaveTextContent('432 шт')
  })

  it('блок «Требует внимания»: замедление, ссылка «Что, если…» с источником и сменой', async () => {
    renderOverview()
    await loaded()
    expect(screen.getByRole('heading', { name: 'В смене было замедление' })).toBeInTheDocument()
    expect(screen.getByText(/40 с вместо 30 с на 2 участках смены/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Что, если убрать замедления/ })).toHaveAttribute(
      'href',
      '/scenarios/compare?source=training-01&shift=shift-s01',
    )
  })

  it('остановки: длительность, причина ИИ и решение мастера — разные колонки; итоги по причинам', async () => {
    renderOverview()
    await loaded()
    const first = screen.getByRole('link', { name: '09:40–10:10' }).closest('tr')!
    expect(first).toHaveTextContent('30 мин')
    expect(first).toHaveTextContent('Поломка')
    const second = screen.getByRole('link', { name: '14:00–14:20' }).closest('tr')!
    expect(second).toHaveTextContent('Анализ не выполнен')
    expect(second).toHaveTextContent('На проверке')
    expect(screen.getByText(/450 мин план · 400 мин работа · 50 мин простой/)).toHaveTextContent(
      'по причинам: Поломка 30 мин, на проверке 20 мин',
    )
    expect(screen.getByRole('link', { name: /Все события/ })).toHaveAttribute(
      'href',
      '/events?source=training-01&shift=shift-s01&status=all',
    )
  })
})

describe('OverviewPage: причина ИИ и решение мастера — разные колонки', () => {
  it('все состояния анализа и решения подписаны словами', async () => {
    const row = (id: string, start: string, extra: Parameters<typeof makeEventRow>[0]) =>
      makeEventRow({ id, start: at(start), end: at(start.replace(':00', ':10')), ...extra })
    const events = [
      row('e-run', '11:00:00', { assessment: runningAssessment() }),
      row('e-err', '11:20:00', { assessment: makeAssessment({ status: 'error' }) }),
      row('e-ins', '11:40:00', { assessment: makeAssessment({ status: 'insufficient_evidence' }) }),
      row('e-clar', '12:00:00', {
        assessment: makeAssessment({ status: 'needs_clarification', category_title: null }),
        review_status: 'needs_clarification',
      }),
      row('e-rev', '12:20:00', {
        decision: makeDecision({ category_title: 'Переналадка' }),
        review_status: 'needs_review',
      }),
    ]
    renderOverview(undefined, reply(s01({ events })))
    await loaded()
    const tr = (time: string) => screen.getByRole('link', { name: new RegExp(`^${time}`) }).closest('tr')!
    expect(tr('11:00')).toHaveTextContent('Анализ выполняется…')
    expect(tr('11:20')).toHaveTextContent('Ошибка анализа')
    expect(tr('11:40')).toHaveTextContent('Недостаточно свидетельств')
    // предложение ИИ без категории — прочерк, а решения ещё нет
    expect(tr('12:00')).toHaveTextContent('— · нужно уточнить')
    expect(tr('12:00')).toHaveTextContent('Нужно уточнить')
    expect(tr('12:20')).toHaveTextContent('Переналадка · нужен пересмотр')
    expect(within(tr('12:20')).getByTitle('После решения поступили новые сведения об остановке')).toBeInTheDocument()
  })
})

describe('OverviewPage: неизвестное — «—», а не 0 (D08, D13)', () => {
  it('неполная смена: выполнение, OEE и брак — прочерки; формула не раскрывается; потери не считаются', async () => {
    renderOverview(undefined, reply(s10()))
    await loaded()
    expect(kpi('Выполнение задания')).toHaveTextContent(/^Выполнение задания—План/)
    expect(kpi('Годные изделия (наблюдаемые)')).toHaveTextContent(`2 757Недовыпуск не установлен`)
    expect(kpi('OEE')).toHaveTextContent('OEE—есть интервалы без связи')
    expect(within(kpi('OEE')).getByRole('button')).toBeDisabled()
    expect(kpi('Брак')).toHaveTextContent('Брак— шт—')
    for (const k of ['Выполнение задания', 'OEE', 'Брак'])
      expect(kpi(k).querySelector('.kpi-value')!.textContent).not.toMatch(/^0/)
    expect(screen.getByText(/Не рассчитывается: в смене есть неизвестные интервалы/)).toBeInTheDocument()
  })

  it('предупреждение «Неполные данные» с минутами без связи и покрытием', async () => {
    renderOverview(undefined, reply(s10()))
    await loaded()
    const alert = screen.getByText('Неполные данные.').closest('[role="status"]')!
    expect(alert).toHaveTextContent('Нет связи 100 мин, покрытие 77,8%.')
    expect(alert).toHaveTextContent('Сводка качества относится только к зарегистрированным циклам.')
    expect(alert).toHaveTextContent('Полный OEE и выполнение задания неизвестны')
    expect(alert).toHaveTextContent('OEE за наблюдаемое время — 78,8% за 350 мин.')
  })

  it('объясняет, почему без сводки ОТК нельзя дать OEE даже за известное время', async () => {
    const analysis = s10()
    analysis.metrics = makeMetrics({
      complete: false,
      oee: null,
      quality_scope: null,
      good: null,
      rejected: null,
      produced: null,
      incomplete_reasons: ['quality_missing'],
    })
    analysis.observed_period = { oee: null, reason: 'quality_missing' }
    renderOverview(undefined, reply(analysis))
    await loaded()
    expect(kpi('OEE')).toHaveTextContent('нет сводки ОТК')
    expect(screen.getByText('OEE за наблюдаемое время неизвестен. Нет сводки ОТК.')).toBeInTheDocument()
  })

  it('«нет связи» на ленте — штриховка, в легенде — «Нет связи (неизвестно)»; «Что, если» не предлагается', async () => {
    renderOverview(undefined, reply(s10()))
    await loaded()
    expect(screen.getByText(/Нет связи \(неизвестно\)/)).toBeInTheDocument()
    expect(document.querySelector('rect.st-unknown')?.getAttribute('fill')).toMatch(/^url\(#hatch-/)
    expect(screen.queryByRole('link', { name: /Что, если/ })).not.toBeInTheDocument()
    expect(screen.getByText(/50 мин простой · 100 мин нет связи/)).toBeInTheDocument()
  })

  it('смена без замедлений и остановок — понятные пустые подписи', async () => {
    renderOverview(undefined, reply(s01({ episodes: [], events: [], downtime_by_category_seconds: {} })))
    await loaded()
    expect(screen.getByText('Замедлений не найдено')).toBeInTheDocument()
    expect(screen.getByText('Остановок в смене нет.')).toBeInTheDocument()
    expect(screen.queryByText('Требует внимания')).not.toBeInTheDocument()
  })
})

describe('OverviewPage: вкладки и переходы', () => {
  it('вкладка хранится в адресе; «Ход смены» — таблица интервалов с записью источника', async () => {
    const { user } = renderOverview()
    await loaded()
    expect(screen.getByRole('tab', { name: 'Циклы' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('2 участка замедления — выберите участок на графике')).toBeInTheDocument()
    await user.click(screen.getByRole('tab', { name: 'Ход смены' }))
    expect(location()).toHaveTextContent('tab=states')
    const statesTable = document.querySelector('.states-tab table') as HTMLElement
    const stop = within(statesTable).getByRole('cell', { name: '09:40–10:10' }).closest('tr')!
    expect(stop).toHaveTextContent('Остановка')
    expect(stop).toHaveTextContent('30 мин')
    expect(stop).toHaveTextContent('st-2')
  })

  it('вкладка «Выпуск» из адреса: график накопленного выпуска и пояснение о браке', async () => {
    renderOverview('/shifts/shift-s01?source=training-01&tab=output')
    await loaded()
    expect(screen.getByRole('img', { name: 'Накопленный выпуск за смену' })).toBeInTheDocument()
    expect(screen.getByText(/Брак известен только из сводки качества за смену/)).toBeInTheDocument()
  })

  it('янтарный участок на графике открывает замедление боковой панелью, не уводя со смены', async () => {
    const { user } = renderOverview('/shifts/shift-s01?source=stream-01')
    await loaded()
    await user.click(screen.getByRole('button', { name: /Замедление 2/ }))
    await waitFor(() => expect(location()).toHaveTextContent('/shifts/shift-s01?source=stream-01&panel=episode%3A2'))
    const panel = await screen.findByRole('dialog', { name: 'Замедление цикла · эпизод 2' })
    // полный экран 04 остаётся доступен из панели
    expect(within(panel).getByRole('link', { name: /Открыть полностью/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01/cycles?source=stream-01&episode=2',
    )
    await user.click(within(panel).getByRole('button', { name: 'Закрыть панель' }))
    await waitFor(() => expect(location()).toHaveTextContent(/^\/shifts\/shift-s01\?source=stream-01$/))
  })

  it('«Разобрать замедления» — первый эпизод', async () => {
    const { user } = renderOverview()
    await loaded()
    await user.click(screen.getByRole('button', { name: /Разобрать замедления/ }))
    await waitFor(() => expect(location()).toHaveTextContent('/shifts/shift-s01?source=training-01&panel=episode%3A1'))
  })

  it('эпизод из ?episode= выделен на графике', async () => {
    renderOverview('/shifts/shift-s01?source=training-01&episode=2')
    await loaded()
    expect(screen.getByRole('button', { name: /Замедление 2/ })).toHaveClass('selected')
    expect(screen.getByRole('button', { name: /Замедление 1/ })).not.toHaveClass('selected')
  })

  it('клик по строке остановки — разбор боковой панелью; ссылка в строке ведёт на полный экран 03', async () => {
    const { user } = renderOverview()
    await loaded()
    expect(screen.getByRole('link', { name: '14:00–14:20' })).toHaveAttribute(
      'href',
      '/events/S01-D1?source=training-01&shift=shift-s01',
    )
    await user.click(screen.getByText('Анализ не выполнен'))
    await waitFor(() =>
      expect(location()).toHaveTextContent('/shifts/shift-s01?source=training-01&panel=event%3AS01-D1'),
    )
    expect(await screen.findByRole('dialog', { name: 'Разбор остановки' })).toBeInTheDocument()
  })
})

describe('Боковая панель остановки', () => {
  const path = `${ORG}/events/S01-D0`
  function openPanel(kind: string | undefined, askAi = true) {
    const stop = makeEventDetail()
    stop.permissions.ask_ai = askAi
    const sources = kind ? [{ slug: stop.source, title: 'Источник', kind }] : []
    return renderApp('/shifts/shift-s01?source=training-01&panel=event:S01-D0', {
      caps: makeCaps(['production.read'], { sources }),
      routes: {
        [ANALYSIS]: reply(s01()),
        [`GET ${path}`]: sequence(reply(stop), reply({ ...stop, assessment: makeAssessment() })),
        [`POST ${path}/assessments`]: reply({ assessment_id: 'as-1', status: 'running' }, 202),
      },
    })
  }

  it.each([
    ['import', true],
    ['stream', true],
    ['import', false],
    [undefined, true],
  ] as const)('вид источника %s, право ask_ai %s: панель получает первую оценку без POST', async (kind, askAi) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { fetch } = openPanel(kind, askAi)
      const panel = within(await screen.findByRole('dialog', { name: 'Разбор остановки' }))
      expect(await panel.findByText('Анализ ИИ ещё не выполнялся')).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(10000))
      expect(await panel.findByText('Предложение ИИ: Поломка')).toBeInTheDocument()
      expect(fetch.callsTo('POST', `${path}/assessments`)).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('в симуляции открытие панели сохраняет запуск с if_missing', async () => {
    const { fetch } = openPanel('simulation')
    const panel = within(await screen.findByRole('dialog', { name: 'Разбор остановки' }))
    expect(await panel.findByText('Предложение ИИ: Поломка')).toBeInTheDocument()
    const calls = fetch.callsTo('POST', `${path}/assessments`)
    expect(calls).toHaveLength(1)
    expect(calls[0].search.get('if_missing')).toBe('true')
  })
})

describe('OverviewPage: загрузка, ошибки и запасной опрос', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('пока данные грузятся — индикатор', async () => {
    renderOverview(undefined, { ...reply(s01()), delay: 50 })
    expect(await screen.findByRole('status')).toHaveTextContent('Загрузка…')
    await loaded()
  })

  it('404 — общий текст без подробностей сервера (ADR-0007)', async () => {
    renderOverview(undefined, errorReply(404, 'not_found', 'Смена shift-s01 организации demo не найдена'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Объект не найден или недоступен в вашей области.')
    expect(alert).not.toHaveTextContent('shift-s01')
  })

  it('закрытая смена без ожидающих разбора остановок загружается один раз', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { fetch } = renderOverview(undefined, reply(s01({ events: [makeEventRow({ decision: makeDecision() })] })))
    await loaded()
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(1)
  })

  it.each([
    { status: 'Анализ не выполнен', stop: makeEventRow() },
    {
      status: 'Анализ выполняется…',
      stop: makeEventRow({ assessment: runningAssessment(), decision: makeDecision() }),
    },
  ])('обзор импорта обновляет «$status» без открытия карточки', async ({ status, stop }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { fetch } = renderOverview(
      undefined,
      sequence(reply(s01({ events: [stop] })), reply(s01({ events: [{ ...stop, assessment: makeAssessment() }] }))),
    )
    await loaded()
    expect(screen.getByText(status)).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(10000))
    expect(await screen.findByText('Поломка', { selector: '.ai-cell' })).toBeInTheDocument()
    await act(() => vi.advanceTimersByTimeAsync(10000))
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(2)
    expect(fetch.callsTo('POST', `${ORG}/events/${stop.id}/assessments`)).toHaveLength(0)
  })

  it('идущая смена без SSE — запасной опрос раз в 2 с без мигания индикатора; после закрытия опрос прекращается', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const live = (produced: number): Analysis =>
      s01({
        status: 'open',
        metrics: makeMetrics({
          complete: false,
          open: true,
          live: {
            as_of: at('10:30:15'),
            planned_elapsed_seconds: 9000,
            unrecorded_seconds: 0,
            produced_cycles: produced,
            availability: 0.8,
            performance: 0.9,
            pace_units_per_hour: 200,
            current_state: 'RUN',
            current_state_since: at('10:10:00'),
            progress: 0.33,
          },
          oee: null,
          fulfillment: null,
          rejected: null,
          good: produced,
          shortfall: null,
          losses: null,
        }),
      })
    const { fetch } = renderOverview(
      undefined,
      sequence(reply(live(500)), reply(live(520)), reply(s01({ events: [] }))),
    )
    await loaded()
    const info = screen.getByText('Смена идёт.').closest('[role="status"]')!
    expect(info).toHaveTextContent('Данные на 10:30:15 (Учебный набор)')
    expect(info).toHaveTextContent('доступность 80,0%, производительность 90,0%')
    expect(screen.getByText(/Обзор смены · идёт/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Станок работает. Темп снижается.' })).toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(2000))
    await waitFor(() => expect(kpi('Годные изделия (наблюдаемые)')).toHaveTextContent('520'))
    // тихая перезагрузка: индикатор загрузки не появляется
    expect(screen.queryByText('Загрузка…')).not.toBeInTheDocument()

    await act(() => vi.advanceTimersByTimeAsync(2000))
    await waitFor(() => expect(screen.getByText(/Обзор смены · завершена/)).toBeInTheDocument())
    const calls = fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`).length
    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(calls)
  })

  it('выбор другой смены в списке — её обзор с тем же источником', async () => {
    const { user } = renderOverview()
    await loaded()
    const picker = screen.getByRole('combobox', { name: 'Дата смены' })
    await within(picker).findByRole('option', { name: '2 ноября 2026 г.' })
    await user.selectOptions(picker, '2026-11-02')
    await waitFor(() => expect(location()).toHaveTextContent('/shifts/shift-s02?source=training-01'))
  })
})
