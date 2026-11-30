/**
 * Экран 16 «Обзор производства за день» — `/overview?source&date[&a&b]`. Правила экрана:
 * - годные — в штуках своего изделия рядом со своим заданием, общей суммы деталей разных изделий нет;
 * - неполная смена — «Нет итога» с причиной, отдельный счётчик, а не 0 и не «ниже задания»;
 * - сравнение раскрывается кнопкой; пара сохраняется в `?a=&b=`, смена дня сбрасывает выбор.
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

const loaded = () => screen.findByRole('heading', { name: 'Обзор производства за день' })
const kpi = (label: string) => screen.getByText(label, { selector: '.kpi-label' }).closest('.kpi') as HTMLElement
const location = () => screen.getByTestId('location')
const shiftsTable = () => screen.getByRole('region', { name: 'Смены по станкам' })
const row = (name: RegExp) => within(shiftsTable()).getByRole('link', { name }).closest('tr')!
/** Раскрыть блок сравнения. */
const openCompare = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Сравнить смены' }))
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
    expect(document.querySelector('.summary-day')).toHaveTextContent('1 ноября 2026 г. · Учебный набор')
  })

  it('итог дня в станках: какие не выполнили задание, у какого нет итога и почему, простой', async () => {
    renderSummary()
    await loaded()
    expect(kpi('Станки')).toHaveTextContent('2 станка')
    expect(kpi('Станки')).toHaveTextContent('Крышка 38 мм, Корпус фильтра')
    expect(kpi('Не выполнили задание')).toHaveTextContent('1 станок')
    expect(kpi('Не выполнили задание')).toHaveTextContent('TPA-01')
    expect(kpi('Без итога')).toHaveTextContent('1 станок')
    expect(kpi('Без итога')).toHaveTextContent('TPA-02 — нет связи 100 мин')
    expect(kpi('Простой станков')).toHaveTextContent('100 мин')
    expect(kpi('Простой станков')).toHaveTextContent('без времени без связи')
  })

  it('строка смены: выпуск рядом с заданием, выполнение, OEE, простой, остановки; ссылки в разбор и очередь', async () => {
    renderSummary()
    await loaded()
    const r = row(/TPA-01 · S01/)
    expect(within(r).getAllByRole('cell').map(cellText)).toEqual([
      'TPA-01 · S01Крышка 38 мм',
      '1 368 годныхЗадание 1 500 шт.',
      '91,2%',
      '76,0%',
      '50 мин',
      '2 всего · 1 на проверке',
    ])
    expect(within(r).getByRole('link', { name: /TPA-01 · S01/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
    expect(within(r).getByRole('link', { name: '1 на проверке' })).toHaveAttribute(
      'href',
      '/events?source=training-01&shift=shift-s01&status=pending',
    )
    expect(within(shiftsTable()).getByRole('link', { name: 'Как считается' })).toHaveAttribute('href', '/help/oee')
  })

  it('неполная смена: годные «по учтённой части», «Нет итога» вместо 0, причина раскрывается', async () => {
    renderSummary()
    await loaded()
    const r = row(/TPA-02 · S10/)
    const cells = within(r).getAllByRole('cell').map(cellText)
    expect(cells[1]).toBe('2 757 годных по учтённой частиЗадание 3 000 шт.')
    expect(cells.slice(2, 4)).toEqual(['Нет итога', 'Нет итога'])
    expect(within(r).getByText('Неполные данные')).toBeInTheDocument()
    expect(within(r).getByText('Без связи 100 мин.')).toBeInTheDocument()
    // в смене нет остановок на проверке — ссылки на очередь нет
    expect(cells[5]).toBe('2 всего')
  })

  it('идущая смена — «Смена ещё идёт» и выпуск «на текущий момент»', async () => {
    renderSummary(
      undefined,
      makeSummary({
        machines: [makeSummaryRow({ open: true, complete: false, fulfillment: null, oee: null, shortfall: null })],
      }),
    )
    await loaded()
    const cells = within(row(/TPA-01 · S01/))
      .getAllByRole('cell')
      .map(cellText)
    expect(cells[1]).toBe('1 368 годных на текущий моментЗадание 1 500 шт.')
    expect(cells.slice(2, 4)).toEqual(['Смена ещё идёт', 'Смена ещё идёт'])
  })

  it('все смены полные — без итога 0 станков, «у всех есть итог»', async () => {
    renderSummary(
      undefined,
      makeSummary({
        machines: [makeSummaryRow()],
        totals: { ...makeSummary().totals, products: ['Крышка 38 мм'], incomplete: 0, machines: 1, shifts: 1 },
      }),
    )
    await loaded()
    expect(kpi('Станки')).toHaveTextContent('1 станок')
    expect(kpi('Без итога')).toHaveTextContent('0 станков')
    expect(kpi('Без итога')).toHaveTextContent('у всех есть итог')
  })
})

describe('SummaryPage: внимание и очередь', () => {
  it('«Требует внимания»: конкретика из строки смены и ссылка на смену', async () => {
    renderSummary(
      undefined,
      makeSummary({
        attention: [
          ...makeSummary().attention,
          { kind: 'incomplete', machine: 'TPA-02', shift: 'S10', shift_id: 'shift-s10', title: 'x', text: 'y' },
        ],
      }),
    )
    await loaded()
    const cards = within(screen.getByRole('region', { name: 'Требует внимания' })).getAllByRole('article')
    expect(cards[0]).toHaveTextContent('Ниже задания')
    expect(cards[0]).toHaveTextContent('TPA-01 · S01 · Крышка 38 мм')
    expect(cards[0]).toHaveTextContent('Не хватило 132 шт.')
    expect(within(cards[0]).getByRole('link', { name: /Открыть смену/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
    expect(cards[1]).toHaveTextContent('Неполные данные')
    expect(cards[1]).toHaveTextContent('Без связи 100 мин.')
  })

  it('без замечаний — итог одной строкой; есть неполные — «Все смены с итогом выполнили задание»', async () => {
    renderSummary(undefined, makeSummary({ attention: [] }))
    await loaded()
    expect(screen.queryByRole('region', { name: 'Требует внимания' })).toBeNull()
    expect(screen.getByText('Все смены с итогом выполнили задание')).toBeInTheDocument()
  })

  it('очередь на проверке: число остановок и ссылка на первую смену с источником', async () => {
    renderSummary(undefined, makeSummary({ pending_events: { count: 3, first_shift_id: 'shift-s01' } }))
    await loaded()
    expect(screen.getByText('3 остановки на проверке')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Открыть очередь/ })).toHaveAttribute(
      'href',
      '/events?source=training-01&shift=shift-s01&status=pending',
    )
  })

  it('сервер прислал область дня — очередь всех доступных смен дня; без права решать — пояснение', async () => {
    renderSummary(
      undefined,
      makeSummary({
        pending_events: {
          count: 3,
          first_shift_id: 'shift-s01',
          filters: { source: 'training-01', date: '2026-11-01', status: 'pending' },
        },
        permissions: { decide: false },
      }),
    )
    await loaded()
    expect(screen.getByRole('link', { name: /Открыть очередь/ })).toHaveAttribute(
      'href',
      '/events?source=training-01&date=2026-11-01&status=pending',
    )
    expect(screen.getByText('Причины подтверждает мастер')).toBeInTheDocument()
  })

  it('всё разобрано — без ссылки на очередь', async () => {
    renderSummary(undefined, makeSummary({ pending_events: { count: 0, first_shift_id: null } }))
    await loaded()
    expect(screen.getByText('Остановок на проверке нет')).toBeInTheDocument()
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
    // блок свёрнут, пока его не раскрыли
    expect(screen.queryByRole('combobox', { name: 'Первая смена' })).toBeNull()
    await openCompare(user)
    expect(screen.getByRole('combobox', { name: 'Первая смена' })).toHaveValue('shift-s01')
    expect(screen.getByRole('combobox', { name: 'Вторая смена' })).toHaveValue('shift-s10')
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))

    const table = (await screen.findByText('Показатель')).closest('table')!
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(1)
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s10/analysis`)).toHaveLength(1)
    await waitFor(() => expect(location()).toHaveTextContent('a=shift-s01&b=shift-s10'))

    const oee = within(table).getByRole('cell', { name: 'OEE' }).closest('tr')!
    expect(within(oee).getAllByRole('cell').map(cellText)).toEqual(['OEE', '76,0%', '—'])
    expect(screen.getByText(/Изделия разные \(Крышка 38 мм и Корпус фильтра\)/)).toBeInTheDocument()
    expect(screen.getByText(/Неизвестные значения показаны «—», а не нулём/)).toBeInTheDocument()
  })

  it('пара из ?a=&b= — блок сразу раскрыт с этой парой: «назад» со смены возвращает сравнение', async () => {
    renderSummary('/overview?source=training-01&a=shift-s10&b=shift-s02')
    await loaded()
    expect(screen.getByRole('combobox', { name: 'Первая смена' })).toHaveValue('shift-s10')
    expect(screen.getByRole('combobox', { name: 'Вторая смена' })).toHaveValue('shift-s02')
  })

  it('одна и та же смена — сравнивать нельзя, подсказка', async () => {
    const { user } = renderSummary()
    await loaded()
    await openCompare(user)
    await user.selectOptions(screen.getByRole('combobox', { name: 'Вторая смена' }), 'shift-s01')
    expect(screen.getByRole('button', { name: 'Сравнить' })).toBeDisabled()
    expect(screen.getByText('Выберите две разные смены.')).toBeInTheDocument()
  })

  it('смена выбора убирает прежний результат — старые данные не подписываются новыми названиями', async () => {
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s02/analysis`]: reply(makeAnalysis()),
    })
    await loaded()
    await openCompare(user)
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))
    await screen.findByText('Показатель')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Вторая смена' }), 'shift-s02')
    expect(screen.queryByText('Показатель')).not.toBeInTheDocument()
  })

  it('заголовок столбца открывает обзор смены', async () => {
    const { user } = renderSummary()
    await loaded()
    await openCompare(user)
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))
    await user.click(await screen.findByRole('button', { name: 'TPA-02 · S10' }))
    await waitFor(() => expect(location()).toHaveTextContent('/shifts/shift-s10?source=training-01'))
  })

  it('ошибка сравнения — текст сервера, кнопка снова доступна', async () => {
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s10/analysis`]: errorReply(500, 'error', 'Расчёт смены недоступен.'),
    })
    await loaded()
    await openCompare(user)
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))
    expect(await screen.findByText('Расчёт смены недоступен.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Сравнить' })).toBeEnabled()
  })

  it('во время сравнения кнопка заблокирована', async () => {
    const second = gated(reply(s10Analysis))
    const { user } = renderSummary(undefined, makeSummary(), {
      [`GET ${ORG}/shifts/shift-s10/analysis`]: second.handler,
    })
    await loaded()
    await openCompare(user)
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))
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
