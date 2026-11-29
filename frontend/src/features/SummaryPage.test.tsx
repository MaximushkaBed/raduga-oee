/**
 * Экран 16 «Сводка руководителя» — `/overview?source&date[&a&b]`. Правила экрана:
 * - годные — в штуках своего изделия, общей суммы деталей разных изделий нет;
 * - смены с неполными данными помечены «*», их неизвестные показатели — «—», а не 0;
 * - сравнение двух смен сохраняется в `?a=&b=`, смена дня сбрасывает выбор.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, gated, makeCaps, reply, type MockRoutes } from '../test/test-utils'
import { makeSummary, makeSummaryRow } from '../test/data/summary'
import { makeAnalysis, makeMetrics } from '../test/fixtures'
import type { Summary } from './summary/types'

const ORG = '/api/v1/organizations/demo'

const s10Analysis = makeAnalysis({
  context: {
    ...makeAnalysis().context,
    machine: 'TPA-02',
    shift: 'S10',
    shift_id: 'shift-s10',
    product: 'Корпус фильтра',
  },
  metrics: makeMetrics({ complete: false, coverage: 0.7777777, oee: null, fulfillment: null, rejected: null }),
})

function renderSummary(
  route = '/overview?source=training-01',
  summary: Summary = makeSummary(),
  routes: MockRoutes = {},
) {
  const user = userEvent.setup()
  const view = renderApp(route, {
    caps: makeCaps(['production.read']),
    routes: {
      [`GET ${ORG}/overview`]: reply(summary),
      [`GET ${ORG}/shifts/shift-s01/analysis`]: reply(makeAnalysis()),
      [`GET ${ORG}/shifts/shift-s10/analysis`]: reply(s10Analysis),
      ...routes,
    },
  })
  return { user, ...view }
}

const loaded = () => screen.findByRole('heading', { name: 'Обзор производства' })
const kpi = (label: string) => screen.getByText(label, { selector: '.kpi-label' }).closest('.kpi') as HTMLElement
const location = () => screen.getByTestId('location')
/** Текст ячейки с обычными пробелами: разделитель тысяч в ru-RU — неразрывный пробел. */
const cellText = (c: HTMLElement) => (c.textContent ?? '').replace(/\s/g, ' ')

describe('SummaryPage: итоги дня и станки', () => {
  it('запрос с источником и днём из адреса', async () => {
    const { fetch } = renderSummary('/overview?source=stream-01&date=2026-11-01')
    await loaded()
    const [req] = fetch.callsTo('GET', `${ORG}/overview`)
    expect(req.url).toBe(`${ORG}/overview?source=stream-01&date=2026-11-01`)
  })

  it('без дня в адресе — день не передаётся, сервер выбирает последний', async () => {
    const { fetch } = renderSummary()
    await loaded()
    expect(fetch.callsTo('GET', `${ORG}/overview`)[0].url).toBe(`${ORG}/overview?source=training-01`)
    expect(screen.getByText('Сводка по станкам за 1 ноября 2026 г.')).toBeInTheDocument()
  })

  it('карточки итогов со склонениями и пояснением про неполные смены', async () => {
    renderSummary()
    await loaded()
    expect(kpi('Станки')).toHaveTextContent('2 станка')
    expect(kpi('Станки')).toHaveTextContent('Крышка 38 мм, Корпус фильтра')
    expect(kpi('Смены ниже задания')).toHaveTextContent('1 смена')
    expect(kpi('Смены ниже задания')).toHaveTextContent('из 2 смен · 1 с неполными данными не учтены')
    expect(kpi('Суммарный простой станков')).toHaveTextContent('100 мин')
  })

  it('строка станка: годные, задание, выполнение, OEE и ссылка на смену с источником', async () => {
    renderSummary()
    await loaded()
    const row = screen.getByRole('cell', { name: 'TPA-01' }).closest('tr')!
    const cells = within(row).getAllByRole('cell').map(cellText)
    expect(cells.slice(0, 7)).toEqual(['TPA-01', 'Крышка 38 мм', 'S01', '1 368', '1 500', '91,2%', '76,0%'])
    expect(within(row).getByRole('link', { name: /Открыть смену/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
    // недовыпуск выделен
    expect(within(row).getByText('91,2%')).toHaveClass('text-stop')
  })

  it('неполная смена: «*» у годных, выполнение и OEE — «—», а не 0', async () => {
    renderSummary()
    await loaded()
    const row = screen.getByRole('cell', { name: 'TPA-02' }).closest('tr')!
    const cells = within(row).getAllByRole('cell').map(cellText)
    expect(cells[3]).toBe('2 757*')
    expect(cells[5]).toBe('—')
    expect(cells[6]).toBe('—')
    expect(screen.getByText(/\* Только по зарегистрированной части смены/)).toBeInTheDocument()
    expect(screen.getByText(/изделия разные, поэтому общей суммы деталей нет/)).toBeInTheDocument()
  })

  it('одно изделие и все смены полные — без лишних оговорок', async () => {
    renderSummary(
      undefined,
      makeSummary({
        machines: [makeSummaryRow()],
        totals: { ...makeSummary().totals, products: ['Крышка 38 мм'], incomplete: 0, machines: 1, shifts: 1 },
      }),
    )
    await loaded()
    expect(screen.queryByText(/общей суммы деталей нет/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Только по зарегистрированной части/)).not.toBeInTheDocument()
    expect(kpi('Станки')).toHaveTextContent('1 станок')
    expect(kpi('Смены ниже задания')).toHaveTextContent('из 1 смены')
  })
})

describe('SummaryPage: внимание и очередь', () => {
  it('«Требует внимания» — текст сервера и ссылка на смену', async () => {
    renderSummary()
    await loaded()
    expect(screen.getByRole('heading', { name: 'TPA-01 ниже задания' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Открыть S01/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
  })

  it('без замечаний — «Все смены выполнили задание»', async () => {
    renderSummary(undefined, makeSummary({ attention: [] }))
    await loaded()
    expect(screen.getByRole('heading', { name: 'Все смены выполнили задание' })).toBeInTheDocument()
  })

  it('очередь на проверке: число остановок и ссылка на первую смену с источником', async () => {
    renderSummary(undefined, makeSummary({ pending_events: { count: 3, first_shift_id: 'shift-s01' } }))
    await loaded()
    expect(screen.getByText('3 остановки')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Открыть очередь/ })).toHaveAttribute(
      'href',
      '/events?source=training-01&shift=shift-s01&status=pending',
    )
  })

  it('сервер прислал область дня — «Открыть очередь дня» ведёт в очередь всех доступных смен дня', async () => {
    renderSummary(
      undefined,
      makeSummary({
        pending_events: {
          count: 3,
          first_shift_id: 'shift-s01',
          filters: { source: 'training-01', date: '2026-11-01', status: 'pending' },
        },
      }),
    )
    await loaded()
    expect(screen.getByRole('link', { name: /Открыть очередь дня/ })).toHaveAttribute(
      'href',
      '/events?source=training-01&date=2026-11-01&status=pending',
    )
  })

  it('всё разобрано — без ссылки на очередь', async () => {
    renderSummary(undefined, makeSummary({ pending_events: { count: 0, first_shift_id: null } }))
    await loaded()
    expect(screen.getByText('0 остановок')).toBeInTheDocument()
    expect(screen.getByText('все остановки дня разобраны')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Открыть очередь/ })).not.toBeInTheDocument()
  })
})

describe('SummaryPage: смена дня и сравнение смен', () => {
  it('выбор дня меняет ?date= и сбрасывает пару для сравнения', async () => {
    const { user } = renderSummary('/overview?source=training-01&date=2026-11-01&a=shift-s01&b=shift-s10')
    await loaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Дата' }), '2026-11-02')
    await waitFor(() => expect(location()).toHaveTextContent('/overview?source=training-01&date=2026-11-02'))
    expect(location()).not.toHaveTextContent('a=')
  })

  it('по умолчанию — первые две смены дня; сравнение по кнопке, пара сохраняется в адресе', async () => {
    const { user, fetch } = renderSummary()
    await loaded()
    expect(screen.getByRole('combobox', { name: 'Первая смена' })).toHaveValue('shift-s01')
    expect(screen.getByRole('combobox', { name: 'Вторая смена' })).toHaveValue('shift-s10')
    await user.click(screen.getByRole('button', { name: 'Сравнить смены' }))

    const table = (await screen.findByText('Показатель')).closest('table')!
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(1)
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s10/analysis`)).toHaveLength(1)
    await waitFor(() => expect(location()).toHaveTextContent('a=shift-s01&b=shift-s10'))

    const oee = within(table).getByRole('cell', { name: 'OEE' }).closest('tr')!
    expect(within(oee).getAllByRole('cell').map(cellText)).toEqual(['OEE', '76,0%', '—'])
    expect(screen.getByText(/Изделия разные \(Крышка 38 мм и Корпус фильтра\)/)).toBeInTheDocument()
    expect(screen.getByText(/Неизвестные значения показаны «—», а не нулём/)).toBeInTheDocument()
  })

  it('пара из ?a=&b= подставляется — «назад» со смены возвращает сравнение', async () => {
    renderSummary('/overview?source=training-01&a=shift-s10&b=shift-s02')
    await loaded()
    expect(screen.getByRole('combobox', { name: 'Первая смена' })).toHaveValue('shift-s10')
    expect(screen.getByRole('combobox', { name: 'Вторая смена' })).toHaveValue('shift-s02')
  })

  it('одна и та же смена — сравнивать нельзя, подсказка', async () => {
    const { user } = renderSummary()
    await loaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Вторая смена' }), 'shift-s01')
    expect(screen.getByRole('button', { name: 'Сравнить смены' })).toBeDisabled()
    expect(screen.getByText('Выберите две разные смены.')).toBeInTheDocument()
  })

  it('смена выбора убирает прежний результат — старые данные не подписываются новыми названиями', async () => {
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s02/analysis`]: reply(makeAnalysis()),
    })
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Сравнить смены' }))
    await screen.findByText('Показатель')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Вторая смена' }), 'shift-s02')
    expect(screen.queryByText('Показатель')).not.toBeInTheDocument()
  })

  it('заголовок столбца открывает обзор смены', async () => {
    const { user } = renderSummary()
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Сравнить смены' }))
    await user.click(await screen.findByRole('button', { name: 'TPA-02 · S10' }))
    await waitFor(() => expect(location()).toHaveTextContent('/shifts/shift-s10?source=training-01'))
  })

  it('ошибка сравнения — текст сервера, кнопка снова доступна', async () => {
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s10/analysis`]: errorReply(500, 'error', 'Расчёт смены недоступен.'),
    })
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Сравнить смены' }))
    expect(await screen.findByText('Расчёт смены недоступен.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сравнить смены' })).toBeEnabled()
  })

  it('во время сравнения кнопка заблокирована', async () => {
    const second = gated(reply(s10Analysis))
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s10/analysis`]: second.handler,
    })
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Сравнить смены' }))
    expect(screen.getByRole('button', { name: 'Сравнение…' })).toBeDisabled()
    second.release()
    await screen.findByText('Показатель')
  })
})

describe('SummaryPage: загрузка и ошибки', () => {
  it('нет доступных смен — пустое состояние с подсказкой', async () => {
    renderSummary(undefined, makeSummary({ context: { ...makeSummary().context, date: null, dates: [] } }))
    expect(await screen.findByRole('heading', { name: 'Нет доступных смен' })).toBeInTheDocument()
  })

  it('403 — понятный текст о правах', async () => {
    renderApp('/overview', {
      caps: makeCaps(['production.read']),
      routes: { [`GET ${ORG}/overview`]: errorReply(403, 'forbidden', 'production.read') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Недостаточно прав для этого раздела.')
  })

  it('пока данные грузятся — индикатор', async () => {
    renderSummary(undefined, makeSummary(), { [`GET ${ORG}/overview`]: { ...reply(makeSummary()), delay: 50 } })
    expect(await screen.findByRole('status')).toHaveTextContent('Загрузка…')
    await loaded()
  })
})
