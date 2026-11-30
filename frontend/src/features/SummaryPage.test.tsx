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
    caps: makeCaps(['production.read'], {
      sources: [
        { slug: 'training-01', title: 'Учебный набор', kind: 'import' },
        { slug: 'demo-floor', title: 'Демо-участок · 5 станков', kind: 'showcase' },
      ],
    }),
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

it('S08: на плане и в таблице одинаковые 99,9% при недовыпуске одной детали', async () => {
  const nearTarget = makeSummaryRow({
    shift: 'S08',
    good: 3649,
    target_good: 3650,
    fulfillment: 3649 / 3650,
    shortfall: 1,
  })
  renderSummary(undefined, makeSummary({ machines: [nearTarget] }))
  await loaded()
  const card = screen.getByRole('link', { name: /TPA-01.*смена S08/s })
  expect(card).toHaveTextContent('Не хватило 1 шт.')
  expect(card).toHaveTextContent('99,9%')
  expect(row(/TPA-01 · S08/)).toHaveTextContent('99,9%')
})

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

  it('строка смены: итог, выпуск к заданию, OEE, простой, ход смены, остановки; ссылки в разбор и очередь', async () => {
    renderSummary()
    await loaded()
    const r = row(/TPA-01 · S01/)
    expect(r).toHaveClass('tone-row', 'below')
    const cells = within(r).getAllByRole('cell').map(cellText)
    expect(cells[0]).toBe('TPA-01 · S01Крышка 38 мм · история станкаНе выполнено')
    expect(within(r).getByRole('link', { name: 'история станка' })).toHaveAttribute(
      'href',
      '/machines/TPA-01?source=training-01',
    )
    expect(cells[1]).toBe('1 368 из 1 50091,2%')
    expect(cells.slice(2, 4)).toEqual(['76,0%', '50 мин'])
    expect(cells[5]).toBe('2 всего1 на проверке')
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

  it('неполная смена: выпуск «по учтённой части», «нет итога» вместо 0, причина раскрывается', async () => {
    renderSummary()
    await loaded()
    const r = row(/TPA-02 · S10/)
    const cells = within(r).getAllByRole('cell').map(cellText)
    expect(cells[1]).toBe('2 757 из 3 000по учтённой части')
    expect(cells[2]).toBe('нет итога')
    expect(within(r).getByText('Нет итога')).toBeInTheDocument()
    expect(within(r).getByText('Без связи 100 мин.')).toBeInTheDocument()
    // в смене нет остановок на проверке — ссылки на очередь нет
    expect(cells[5]).toBe('2 всегоразобраны')
  })

  it('идущая смена — «Идёт» и выпуск «на текущий момент»', async () => {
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
    expect(cells[0]).toContain('Идёт')
    expect(cells[1]).toBe('1 368 из 1 500на текущий момент')
    expect(cells[2]).toBe('нет итога')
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
  it('схема участка: карточка на каждую смену — состояние, цифры, причина и ссылка на смену', async () => {
    renderSummary()
    await loaded()
    const plan = screen.getByRole('region', { name: 'Схема участка «Пластмассы»' })
    expect(plan).toHaveTextContent('Условный план')
    const list = within(plan).getByRole('list', { name: 'Станки участка' })
    // карточка — ссылка на смену; под мини-графиком — отдельная ссылка на историю станка
    const cards = [...list.querySelectorAll<HTMLAnchorElement>('a.floor-machine')]
    expect(cards).toHaveLength(2)
    expect(within(list).getByRole('link', { name: 'История TPA-01 →' })).toHaveAttribute(
      'href',
      '/machines/TPA-01?source=training-01',
    )
    expect(cards[0]).toHaveAttribute('href', '/shifts/shift-s01?source=training-01')
    expect(cards[0]).toHaveClass('below')
    expect(cards[0]).toHaveTextContent('TPA-01Не выполнил задание')
    expect(cards[0]).toHaveTextContent('Не хватило 132 шт.')
    expect(cellText(cards[0])).toContain('Выполнение91,2%')
    // неполная смена: «нет итога» словами, причина из строки смены
    expect(cards[1]).toHaveClass('none')
    expect(cards[1]).toHaveTextContent('Выполнениенет итога')
    expect(cards[1]).toHaveTextContent('Без связи 100 мин.')
  })

  it('отметка сервера незнакомого вида не теряется — текстом под схемой', async () => {
    const extra = {
      kind: 'maintenance_due',
      machine: 'TPA-01',
      shift: 'S01',
      shift_id: 'shift-s01',
      title: 'ТО',
      text: 'Пора на ТО.',
    }
    renderSummary(undefined, makeSummary({ attention: [...makeSummary().attention, extra] }))
    await loaded()
    expect(screen.getByText('Пора на ТО.', { exact: false })).toHaveTextContent('ТО — Пора на ТО.')
  })

  it('выбор источника — новый адрес без дня и пары сравнения', async () => {
    const { user } = renderSummary('/overview?source=training-01&date=2026-11-01&a=shift-s01&b=shift-s10')
    await loaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Источник данных' }), 'demo-floor')
    await waitFor(() => expect(location()).toHaveTextContent(/^\/overview\?source=demo-floor$/))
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
