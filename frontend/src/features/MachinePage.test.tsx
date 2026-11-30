/**
 * Экран «Станок»: находка с числом смен и оговоркой про малую выборку, смены внахлёст со ссылками,
 * переключение станка в адресе, пустой источник и 404 для станка вне области.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, reply } from '../test/test-utils'
import { findingText, type HistoryShift, type MachineHistory } from './machine/history'

const URL = '/api/v1/organizations/demo/machines/TPA-02/history'
const H = 3600

const shift = (id: string, overrides: Partial<HistoryShift> = {}): HistoryShift => ({
  shift_id: id,
  shift: id.toUpperCase(),
  date: '2026-11-01',
  product: 'Крышка',
  start: '2026-11-01T03:00:00Z',
  end: '2026-11-01T11:00:00Z',
  complete: true,
  open: false,
  incomplete_reasons: [],
  good: 3535,
  target_good: 3650,
  fulfillment: 0.968,
  oee: 0.786,
  stop_seconds: 3000,
  no_signal_seconds: 0,
  ideal_cycle_s: 24,
  timeline: [
    { state: 'RUN', from_s: 0, to_s: 5 * H },
    { state: 'STOP', from_s: 5 * H, to_s: 5.5 * H },
    { state: 'RUN', from_s: 5.5 * H, to_s: 8 * H },
  ],
  cycle_bins: [25, 25, null, 26],
  ...overrides,
})

const history = (overrides: Partial<MachineHistory> = {}): MachineHistory => ({
  machine: 'TPA-02',
  source: 'training-01',
  machines: ['TPA-01', 'TPA-02'],
  hours: 8,
  cycle_bin_minutes: 15,
  shifts: [shift('s02'), shift('s04')],
  by_hour: Array.from({ length: 8 }, (_, i) => ({
    hour: i + 1,
    run_seconds: 3600,
    stop_seconds: i === 5 ? 3600 : 0,
    no_signal_seconds: 0,
    stop_shifts: i === 5 ? 2 : 0,
    no_signal_shifts: 0,
  })),
  findings: [
    {
      state: 'STOP',
      from_hour: 6,
      to_hour: 7,
      share: 0.63,
      shifts_in_window: 2,
      shifts_with_state: 2,
      shifts_total: 2,
    },
  ],
  cycle_profile: [25, 25, null, 26],
  ...overrides,
})

describe('findingText', () => {
  it('часы, доля и число смен в одной фразе', () => {
    expect(findingText(history().findings[0])).toBe(
      'Остановки — чаще всего на 6–7-м часу смены: 63% всех минут, в 2 из 2 смен.',
    )
  })
})

describe('MachinePage', () => {
  it('находка с оговоркой о малой выборке, смены внахлёст ведут в разбор смены', async () => {
    renderApp('/machines/TPA-02?source=training-01', { routes: { [`GET ${URL}`]: reply(history()) } })
    expect(await screen.findByRole('heading', { level: 1, name: 'Станок TPA-02' })).toBeInTheDocument()
    expect(screen.getByText(/Остановки — чаще всего на 6–7-м часу смены/)).toBeInTheDocument()
    expect(screen.getByText(/Смен 2 — это наблюдение, а не правило/)).toBeInTheDocument()
    const rows = within(screen.getByRole('list', { name: /Смены станка по времени/ })).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(within(rows[0]).getByRole('link')).toHaveAttribute('href', '/shifts/s02?source=training-01')
    expect(rows[0].querySelector('.seg-STOP')).toHaveStyle({ left: `${(5 / 8) * 100}%` })
  })

  it('без повторений — честно «явных повторений нет»', async () => {
    renderApp('/machines/TPA-02?source=training-01', { routes: { [`GET ${URL}`]: reply(history({ findings: [] })) } })
    expect(await screen.findByText(/Явных повторений по часам смены нет/)).toBeInTheDocument()
  })

  it('выбор станка — новый адрес с тем же источником', async () => {
    renderApp('/machines/TPA-02?source=training-01', { routes: { [`GET ${URL}`]: reply(history()) } })
    await screen.findByRole('heading', { level: 1, name: 'Станок TPA-02' })
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Станок' }), 'TPA-01')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/machines/TPA-01?source=training-01'))
  })

  it('смен нет — подсказка выбрать другой источник', async () => {
    renderApp('/machines/TPA-02?source=training-01', { routes: { [`GET ${URL}`]: reply(history({ shifts: [] })) } })
    expect(await screen.findByRole('heading', { name: 'Смен нет' })).toBeInTheDocument()
  })

  it('станок вне области — тот же 404, что и несуществующий', async () => {
    renderApp('/machines/TPA-02?source=training-01', {
      routes: { [`GET ${URL}`]: errorReply(404, 'not_found', 'Станок не найден.') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
  })
})
