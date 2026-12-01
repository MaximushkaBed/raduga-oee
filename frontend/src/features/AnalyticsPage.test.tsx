/**
 * Раздел «Аналитика»: матрица корреляций. Главное: сказано, по скольким сменам и какие не вошли
 * (с понятной причиной, а не кодом); фильтр станка уходит в адрес и запрос; при малом числе смен —
 * пояснение; пустая ячейка объясняет, почему пуста; пара по формуле не попадает в «сильные связи».
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type RecordedRequest } from '../test/test-utils'
import type { CorrelationCell, CorrelationReport } from './analytics/correlations'
import type { AnalyticsDashboard } from './analytics/dashboard'

const URL = '/api/v1/organizations/demo/analytics/correlations'
const DASH = '/api/v1/organizations/demo/analytics/dashboard'
const METRICS = [
  { key: 'oee', title: 'OEE', unit: 'доля' },
  { key: 'availability', title: 'Доступность', unit: 'доля' },
  { key: 'stop_minutes', title: 'Простой', unit: 'мин' },
]
const c = (r: number | null, extra: Partial<CorrelationCell> = {}): CorrelationCell => ({
  r,
  n: 9,
  reason: r === null ? 'constant' : null,
  definitional: false,
  ...extra,
})

const report = (overrides: Partial<CorrelationReport> = {}): CorrelationReport => ({
  source: 'training-01',
  machine: null,
  machines: ['TPA-01', 'TPA-02'],
  method: 'pearson',
  min_shifts: 5,
  shifts_used: 9,
  shifts_excluded: 1,
  excluded_reasons: { no_signal: 1, quality_partial_scope: 1 },
  metrics: METRICS,
  cells: [
    [c(1), c(0.92, { definitional: true }), c(-0.92)],
    [c(0.92, { definitional: true }), c(1), c(null)],
    [c(-0.92), c(null), c(1)],
  ],
  ...overrides,
})

const H = 3600
const dashboard = (overrides: Partial<AnalyticsDashboard> = {}): AnalyticsDashboard => ({
  source: 'training-01',
  machine: null,
  machines: ['TPA-01', 'TPA-02'],
  hours: 3,
  totals: {
    shifts: 3,
    complete_shifts: 2,
    oee: 0.796,
    fulfillment: 0.98,
    reject_share: 0.026,
    stop_seconds: 2 * H,
    unreviewed_stop_seconds: 0.5 * H,
    ai_stop_seconds: 0.5 * H,
    no_signal_seconds: 0.25 * H,
  },
  pareto: {
    total_seconds: 2 * H,
    items: [
      {
        category: 'changeover',
        title: 'Переналадка',
        origin: 'master',
        seconds: H,
        events: 2,
        shift_ids: ['s1'],
        share: 0.5,
        cumulative_share: 0.5,
      },
      {
        category: 'failure',
        title: 'Поломка',
        origin: 'ai',
        seconds: 0.5 * H,
        events: 1,
        shift_ids: ['s2'],
        share: 0.25,
        cumulative_share: 0.75,
      },
      {
        category: 'unreviewed',
        title: 'Не разобрано',
        origin: 'unreviewed',
        seconds: 0.5 * H,
        events: 1,
        shift_ids: ['s3'],
        share: 0.25,
        cumulative_share: 1,
      },
    ],
  },
  shifts: [
    { id: 's1', name: 'S01', machine: 'TPA-01', stop: [0, H, 0], gap: [0, 0, 0], oee: 0.76 },
    { id: 's2', name: 'S02', machine: 'TPA-02', stop: [0, 0, 0.5 * H], gap: [0, 0, 0], oee: 0.82 },
    { id: 's3', name: 'S03', machine: 'TPA-01', stop: [0, 0.5 * H, 0], gap: [0.25 * H, 0, 0], oee: null },
  ].map((r) => ({
    shift_id: r.id,
    shift: r.name,
    machine: r.machine,
    date: '2026-11-01',
    complete: r.oee !== null,
    open: false,
    incomplete_reasons: r.oee === null ? ['no_signal'] : [],
    oee: r.oee,
    fulfillment: r.oee === null ? null : 0.95,
    stop_seconds: r.stop.reduce((a, b) => a + b, 0),
    no_signal_seconds: r.gap.reduce((a, b) => a + b, 0),
    stop_by_hour: r.stop,
    no_signal_by_hour: r.gap,
  })),
  machine_cards: [
    {
      machine: 'TPA-01',
      shifts: 2,
      complete_shifts: 1,
      oee: 0.76,
      fulfillment: 0.95,
      reject_share: 0.02,
      stop_seconds: 1.5 * H,
      unreviewed_stop_seconds: 0.5 * H,
      ai_stop_seconds: 0,
      no_signal_seconds: 0.25 * H,
      top_causes: [],
      findings: [
        {
          state: 'STOP',
          from_hour: 2,
          to_hour: 3,
          share: 1,
          shifts_in_window: 2,
          shift_ids: ['s1', 's3'],
          shifts_with_state: 2,
          shifts_total: 2,
        },
      ],
    },
  ],
  ...overrides,
})

describe('AnalyticsPage: дашборд', () => {
  const routes = (d = dashboard()) => ({ [`GET ${URL}`]: reply(report()), [`GET ${DASH}`]: reply(d) })

  it('итоги периода: OEE по полным сменам, неразобранный простой, «без связи» отдельно', async () => {
    renderApp('/analytics?source=training-01', { routes: routes() })
    const kpis = await screen.findByRole('region', { name: 'Итоги периода' })
    expect(within(kpis).getByText('OEE').nextElementSibling).toHaveTextContent('79,6%')
    expect(kpis).toHaveTextContent('по 2 полным сменам · 1 без итога')
    expect(within(kpis).getByText('Простой').nextElementSibling).toHaveTextContent('120 мин')
    expect(kpis).toHaveTextContent('30 мин без установленной причины')
    expect(within(kpis).getByText('Без связи').nextElementSibling).toHaveTextContent('15 мин')
  })

  it('причины: вывод в заголовке, происхождение подписано, неразобранное ведёт в очередь', async () => {
    renderApp('/analytics?source=training-01', { routes: routes() })
    const causes = await screen.findByRole('region', { name: 'Больше всего простоя — переналадка: 50%' })
    const rows = within(causes).getAllByRole('listitem')
    expect(rows[0].querySelector('.dash-bar i')).toHaveStyle({ width: '50%' })
    expect(rows.map((r) => r.textContent)).toEqual([
      'Переналадкаподтвердил мастер60 мин50% · 2 случая',
      'Поломкапредложил ИИ, ждёт мастера30 мин25% · 1 случай',
      'Не разобранопричина не установлена30 мин25% · 1 случай',
    ])
    expect(within(causes).getByRole('link', { name: 'Разобрать остановки' })).toHaveAttribute(
      'href',
      '/events?source=training-01&status=pending',
    )
  })

  it('тепловая карта: строки по станкам, минуты в ячейке, без связи подписано', async () => {
    renderApp('/analytics?source=training-01', { routes: routes() })
    const heat = await screen.findByRole('table', { name: 'Минуты простоя по часам смены' })
    const rows = within(heat).getAllByRole('row').slice(1)
    expect(rows.map((r) => within(r).getByRole('link').textContent)).toEqual([
      'S01 · TPA-01',
      'S03 · TPA-01',
      'S02 · TPA-02',
    ])
    expect(within(rows[0]).getByText('S01, 2-й час: простой 60 мин')).toBeInTheDocument()
    expect(within(rows[1]).getByText('S03, 1-й час: простой не зарегистрирован, без связи 15 мин')).toBeInTheDocument()
  })

  it('тренд: у каждого станка своя линия, а не одна через смены разных станков', async () => {
    renderApp('/analytics?source=training-01', { routes: routes() })
    const trend = await screen.findByRole('region', { name: 'Как менялись смены' })
    expect(
      within(trend)
        .getAllByRole('img')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(['OEE и выполнение TPA-01 по сменам', 'OEE и выполнение TPA-02 по сменам'])
    // ссылок внутри картинки нет: клик не перезагружает приложение
    expect(within(trend).queryAllByRole('link')).toHaveLength(0)
  })

  it('карточка станка: итоги и повторяющееся время остановок', async () => {
    renderApp('/analytics?source=training-01', { routes: routes() })
    const card = await screen.findByRole('article', { name: 'Станок TPA-01' })
    expect(card).toHaveTextContent('Остановки — чаще всего на 2–3-м часу смены: 100% всех минут, в 2 из 2 смен.')
    expect(within(card).getByRole('link', { name: 'История станка' })).toHaveAttribute(
      'href',
      '/machines/TPA-01?source=training-01',
    )
  })

  it('ошибка дашборда не прячет связи показателей', async () => {
    renderApp('/analytics?source=training-01', {
      routes: {
        [`GET ${URL}`]: reply(report()),
        [`GET ${DASH}`]: errorReply(503, 'unavailable', 'Сервис недоступен.'),
      },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис недоступен.')
    expect(await screen.findByRole('table', { name: 'Матрица корреляций показателей по сменам' })).toBeInTheDocument()
  })
})

describe('AnalyticsPage', () => {
  it('основа расчёта, исключённые смены с причинами, сильные связи без пар по формуле', async () => {
    renderApp('/analytics', { routes: { [`GET ${URL}`]: reply(report()), [`GET ${DASH}`]: reply(dashboard()) } })
    // основа расчёта — карточками: «9 из 10» и причины исключения словами
    // основа расчёта связей — одной строкой под заголовком «Связи показателей»
    expect(await screen.findByText(/^Смен в расчёте: 9 из 10/)).toBeInTheDocument()
    expect(screen.getByText(/^Не вошли 1 смена/)).toHaveTextContent(
      'Не вошли 1 смена: их показатели неизвестны (есть интервалы без связи — 1, сводка ОТК не за всю смену — 1).',
    )
    const strong = screen.getByRole('region', { name: 'Сильные связи' })
    const rows = within(strong).getAllByRole('row').slice(1)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toHaveClass('corr-pair-neg')
    expect(
      within(rows[0])
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['OEE и Простой', 'один растёт, другой падает', '−0,92', '9'])
    expect(screen.getByRole('link', { name: 'Аналитика' })).toHaveClass('active')
  })

  it('матрица: строки и столбцы — показатели, пустая ячейка объясняет причину', async () => {
    renderApp('/analytics', { routes: { [`GET ${URL}`]: reply(report()), [`GET ${DASH}`]: reply(dashboard()) } })
    const table = await screen.findByRole('table', { name: 'Матрица корреляций показателей по сменам' })
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['OEE', 'Доступность', 'Простой'])
    const row = within(table).getByRole('row', { name: /^Доступность/ })
    const cells = within(row).getAllByRole('cell')
    expect(cells[0]).toHaveTextContent('0,92')
    expect(cells[0]).toHaveAttribute('title', expect.stringMatching(/Связаны формулой расчёта/))
    expect(cells[2]).toHaveTextContent('—')
    expect(cells[2]).toHaveAttribute('title', 'Доступность × Простой: Показатель не менялся — связь не определена')
  })

  it('выбор станка — в адресе и в запросе; «Все станки» убирает фильтр', async () => {
    const { fetch } = renderApp('/analytics?source=training-01', {
      routes: {
        [`GET ${URL}`]: (req: RecordedRequest) => reply(report({ machine: req.search.get('machine') })),
      },
    })
    // станки приходят в ответе — выбор доступен после загрузки
    await screen.findByRole('option', { name: 'TPA-02' })
    const select = screen.getByRole('combobox', { name: 'Станок' })
    await userEvent.selectOptions(select, 'TPA-02')
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('/analytics?source=training-01&machine=TPA-02'),
    )
    await userEvent.selectOptions(select, '')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/analytics\?source=training-01$/))
    expect(fetch.callsTo('GET', URL).map((r) => r.search.get('machine'))).toEqual([null, 'TPA-02', null])
  })

  it('мало полных смен — пояснение, что выбрать', async () => {
    renderApp('/analytics', {
      routes: { [`GET ${URL}`]: reply(report({ shifts_used: 3, shifts_excluded: 0, excluded_reasons: {} })) },
    })
    expect(await screen.findByText(/нужно не меньше 5 полных смен/)).toBeInTheDocument()
    expect(screen.queryByText(/Не вошли/)).toBeNull()
    expect(screen.getByText('Все смены полные.')).toBeInTheDocument()
  })

  it('ошибка сервера — плашка с повтором', async () => {
    renderApp('/analytics', {
      routes: {
        [`GET ${URL}`]: errorReply(503, 'unavailable', 'Сервис недоступен.'),
        [`GET ${DASH}`]: reply(dashboard()),
      },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис недоступен.')
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  })
})

const report_corr = () => report()

describe('AnalyticsPage: отчёт ИИ', () => {
  const REPORT = '/api/v1/organizations/demo/analytics/report'
  const narrative = {
    summary: 'OEE за период 79,6%.',
    totals: 'Выполнение 98%.',
    causes: 'Причина простоя не установлена.',
    timing: 'Остановки во 2-м часу.',
    trend: 'Ровно.',
    machines: [{ machine: 'TPA-01', text: 'Простой 90 мин.' }],
    actions: ['Разобрать остановки TPA-01.'],
  }
  const report = {
    source: 'training-01',
    machine: null,
    generated_at: '2026-12-01T02:55:00+05:00',
    model: 'gemini-2.5-flash',
    facts: {
      period: { source: 'Учебный набор', machine: 'все станки', from: '2026-11-01', to: '2026-11-05', shifts: 3 },
    },
    narrative,
  }

  it('без подключённой модели кнопка отчёта неактивна', async () => {
    renderApp('/analytics?source=training-01', {
      caps: makeCaps(['production.read', 'ai.ask'], { ai: { configured: false } }),
      routes: { [`GET ${URL}`]: reply(report_corr()), [`GET ${DASH}`]: reply(dashboard()) },
    })
    expect(await screen.findByRole('button', { name: 'Собрать отчёт ИИ (Word)' })).toBeDisabled()
  })

  it('окно: текст ИИ по разделам рядом с графиками, шаги, кнопка Word', async () => {
    const user = userEvent.setup()
    const { fetch } = renderApp('/analytics?source=training-01', {
      caps: makeCaps(['production.read', 'ai.ask'], { ai: { configured: true } }),
      routes: {
        [`GET ${URL}`]: reply(report_corr()),
        [`GET ${DASH}`]: reply(dashboard()),
        [`POST ${REPORT}`]: reply(report),
      },
    })
    await user.click(await screen.findByRole('button', { name: 'Собрать отчёт ИИ (Word)' }))
    const dialog = await screen.findByRole('dialog', { name: 'Отчёт ИИ по аналитике' })
    expect(await within(dialog).findByText('OEE за период 79,6%.')).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Учебный набор · все станки · смен: 3')
    expect(within(dialog).getByText('Разобрать остановки TPA-01.').tagName).toBe('LI')
    expect(within(dialog).getByRole('button', { name: 'Скачать Word' })).toBeEnabled()
    expect(fetch.callsTo('POST', REPORT)[0].url).toBe(`${REPORT}?source=training-01`)
  })
})
