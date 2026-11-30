/**
 * Раздел «Аналитика»: матрица корреляций. Главное: сказано, по скольким сменам и какие не вошли
 * (с понятной причиной, а не кодом); фильтр станка уходит в адрес и запрос; при малом числе смен —
 * пояснение; пустая ячейка объясняет, почему пуста; пара по формуле не попадает в «сильные связи».
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, reply, type RecordedRequest } from '../test/test-utils'
import type { CorrelationCell, CorrelationReport } from './analytics/correlations'

const URL = '/api/v1/organizations/demo/analytics/correlations'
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

describe('AnalyticsPage', () => {
  it('основа расчёта, исключённые смены с причинами, сильные связи без пар по формуле', async () => {
    renderApp('/analytics', { routes: { [`GET ${URL}`]: reply(report()) } })
    // основа расчёта — карточками: «9 из 10» и причины исключения словами
    expect((await screen.findByText('Смен в расчёте')).nextElementSibling).toHaveTextContent('9 из 10')
    expect(screen.getByText(/^Не вошли 1 смена/)).toHaveTextContent(
      'Не вошли 1 смена: их показатели неизвестны (есть интервалы без связи — 1, сводка ОТК не за всю смену — 1)',
    )
    expect(screen.getByText('Сильных связей').nextElementSibling).toHaveTextContent('1')
    expect(screen.getByText('Станков').nextElementSibling).toHaveTextContent('2')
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
    renderApp('/analytics', { routes: { [`GET ${URL}`]: reply(report()) } })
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
    expect(screen.getByText('все смены полные')).toBeInTheDocument()
  })

  it('ошибка сервера — плашка с повтором', async () => {
    renderApp('/analytics', { routes: { [`GET ${URL}`]: errorReply(503, 'unavailable', 'Сервис недоступен.') } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервис недоступен.')
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  })
})
