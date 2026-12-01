/**
 * Экран 02 «Смены» и выбор смены в шапке экрана 01. Главное правило ТЗ: неизвестное — «—», а не 0.
 * У неполной смены (нет связи) годные — только по зарегистрированной части (помечены «*»), а выполнение
 * и OEE неизвестны: показать их нулём значило бы выдать догадку за провал смены.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { makeAnalysis, makeMetrics } from '../test/fixtures'
import { incompleteShift, makeShift } from '../test/data/shifts'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, renderWithApp, reply, type MockReply } from '../test/test-utils'
import { ShiftPicker } from './overview/ShiftPicker'

const SHIFTS = '/api/v1/organizations/demo/shifts'
/** Неразрывный пробел — разделитель тысяч в ru-RU. */
const NBSP = String.fromCharCode(0xa0)

/** Через маршруты приложения: страница монтируется уже с загруженной сессией, как у пользователя. */
function renderShifts(route = '/shifts?source=training-01', shifts: MockReply = reply({ data: [] })) {
  const user = userEvent.setup()
  const view = renderApp(route, { routes: { [`GET ${SHIFTS}`]: shifts } })
  return { user, ...view }
}

/** Ячейки строки без первой — флажка «выбор для сравнения». */
const cells = (name: string) =>
  within(screen.getByRole('row', { name: new RegExp(name) }))
    .getAllByRole('cell')
    .slice(1)
    .map((c) => c.textContent)

describe('ShiftsPage: таблица смен', () => {
  it('полная смена: итог плашкой, выпуск к заданию с процентом, OEE, данные полные', async () => {
    renderShifts('/shifts?source=training-01', reply({ data: [makeShift()] }))
    const row = await screen.findByRole('row', { name: /S01/ })
    expect(row).toHaveClass('tone-row', 'below')
    expect(cells('S01')).toEqual([
      'Открыть смену S01Крышка 38 ммНе выполнено',
      'TPA-01История станка',
      `1${NBSP}368 из 1${NBSP}50091,2%`,
      '76,0%',
      'Полные',
      'разобраны',
    ])
  })

  it('неполная смена: «нет итога», выпуск «по учтённой части», без связи — плашкой; на проверке — ссылка', async () => {
    renderShifts('/shifts?source=training-01', reply({ data: [makeShift(), incompleteShift()] }))
    await screen.findByRole('row', { name: /S03/ })
    const [shift, , output, oee, data, events] = cells('S03')
    expect(shift).toContain('Нет итога')
    expect(output).toBe(`1${NBSP}102 из 1${NBSP}500по учтённой части`)
    expect(oee).toBe('нет итога')
    expect(data).toBe('Без связи 50 мин')
    expect(events).toBe('2 на проверке')
    expect(
      within(screen.getByRole('row', { name: /S03/ })).getByRole('link', { name: '2 на проверке' }),
    ).toHaveAttribute('href', expect.stringContaining('status=pending'))
  })

  it('неизвестные годные — «—», а не 0', async () => {
    renderShifts('/shifts?source=training-01', reply({ data: [incompleteShift({ good: null })] }))
    await screen.findByRole('row', { name: /S03/ })
    expect(cells('S03')[2]).toBe(`— из 1${NBSP}500по учтённой части`)
  })

  it('итоги: число смен, станков и дней с правильным окончанием, сколько с неполными данными', async () => {
    renderShifts(
      '/shifts?source=training-01',
      reply({ data: [makeShift(), incompleteShift(), makeShift({ id: 's2', external_id: 'S02' })] }),
    )
    expect(await screen.findByText(/с неполными данными/)).toHaveTextContent(
      '3 смены · 2 станка · 2 дня · 1 с неполными данными',
    )
  })

  it('один станок и одна смена — «1 смена · 1 станок · 1 день»', async () => {
    renderShifts('/shifts?source=training-01', reply({ data: [makeShift()] }))
    expect(await screen.findByText(/с неполными данными/)).toHaveTextContent(
      '1 смена · 1 станок · 1 день · 0 с неполными данными',
    )
  })

  it('пустой список — нулевые итоги', async () => {
    renderShifts()
    expect(await screen.findByText(/с неполными данными/)).toHaveTextContent('0 смен · 0 станков · 0 дней')
  })

  it('источник из адреса уходит в запрос — переход «назад» не переключает его молча', async () => {
    const { fetch } = renderShifts('/shifts?source=plant-import')
    await screen.findByText(/с неполными данными/)
    expect(fetch.callsTo('GET', SHIFTS)[0].url).toBe(`${SHIFTS}?source=plant-import`)
  })

  it('без source в адресе — источник по умолчанию из /capabilities', async () => {
    const { fetch } = renderShifts('/shifts')
    await screen.findByText(/с неполными данными/)
    expect(fetch.callsTo('GET', SHIFTS)[0].url).toBe(`${SHIFTS}?source=training-01`)
  })

  it('отсечка until: в запросе и в подзаголовке местным временем из ISO', async () => {
    const until = '2026-11-07T16:00:00+05:00'
    const { fetch } = renderShifts(`/shifts?source=training-01&until=${encodeURIComponent(until)}`)
    expect(await screen.findByText(/история с отсечкой/)).toHaveTextContent('история с отсечкой 07.11 16:00')
    // подзаголовок берётся из адреса сразу, а запрос смен уходит позже, после загрузки сессии, — ждём сам
    // запрос (без ожидания тест изредка падал при полном параллельном прогоне)
    await waitFor(() => expect(fetch.callsTo('GET', SHIFTS)[0]?.search.get('until')).toBe(until))
  })

  it('свободное место строки сохраняет список, ссылка истории открывает станок', async () => {
    const { user } = renderShifts('/shifts?source=training-01', reply({ data: [makeShift()] }))
    const link = await screen.findByRole('link', { name: 'Открыть смену S01' })
    // настоящий адрес у ссылки — для «открыть в новой вкладке»
    expect(link).toHaveAttribute('href', '/shifts/shift-s01?source=training-01')
    await user.click(screen.getByRole('row', { name: /S01/ }))
    expect(screen.getByTestId('location')).toHaveTextContent('/shifts?source=training-01')
    await user.click(screen.getByRole('link', { name: 'История станка' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/machines/TPA-01?source=training-01')
  })

  it('клик по самой ссылке тоже переходит внутри приложения, без перезагрузки страницы', async () => {
    const { user } = renderShifts('/shifts?source=training-01', reply({ data: [makeShift()] }))
    await user.click(await screen.findByRole('link', { name: 'Открыть смену S01' }))
    expect(screen.getByTestId('location')).toHaveTextContent('/shifts/shift-s01?source=training-01')
  })

  it('ошибка — общий текст 404 без подробностей; пока грузится — индикатор', async () => {
    renderShifts('/shifts?source=training-01', { ...errorReply(404, 'not_found', 'Источник x не найден'), delay: 30 })
    await waitFor(() => expect(screen.getByText('Загрузка…')).toBeInTheDocument())
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

describe('ShiftsPage: группировка по дням', () => {
  it('смены одного дня — под общей датой с итогом дня, разные дни — отдельными группами', async () => {
    renderShifts(
      '/shifts?source=training-01',
      reply({
        data: [makeShift(), makeShift({ id: 's2', external_id: 'S02', machine: 'TPA-02' }), incompleteShift()],
      }),
    )
    const day1 = await screen.findByRole('rowheader', { name: /1 ноября 2026/ })
    expect(day1).toHaveTextContent('2 станка · 2 не выполнены')
    expect(screen.getByRole('rowheader', { name: /2 ноября 2026/ })).toHaveTextContent('1 станок · 1 без итога')
    // группа дня — свой tbody: строки S01 и S02 под первой датой, S03 — под второй
    const groups = screen.getAllByRole('rowgroup').slice(1)
    expect(
      within(groups[0])
        .getAllByRole('link', { name: /^Открыть смену S0/ })
        .map((a) => a.textContent),
    ).toEqual(['Открыть смену S01', 'Открыть смену S02'])
    expect(within(groups[1]).getByRole('link', { name: 'Открыть смену S03' })).toBeInTheDocument()
  })
})

describe('ShiftPicker: выбор станка и даты', () => {
  const shifts = [
    makeShift({ id: 'a-02', machine: 'TPA-01', date: '2026-11-02' }),
    makeShift({ id: 'a-01', machine: 'TPA-01', date: '2026-11-01' }),
    makeShift({ id: 'b-01', machine: 'TPA-02', date: '2026-11-01' }),
    makeShift({ id: 'b-03', machine: 'TPA-02', date: '2026-11-03' }),
  ]
  const current = { ...makeAnalysis().context, machine: 'TPA-01', date: '2026-11-01' }

  function renderPicker(source = 'training-01', data: MockReply = reply({ data: shifts })) {
    const onPick = vi.fn()
    const user = userEvent.setup()
    const view = renderWithApp(<ShiftPicker org="demo" source={source} current={current} onPick={onPick} />, {
      caps: makeCaps(['production.read'], {
        sources: [
          { slug: 'training-01', title: 'Учебный набор', kind: 'training' },
          { slug: 'plant-import', title: 'Импорт CSV цеха', kind: 'import' },
        ],
      }),
      routes: { [`GET ${SHIFTS}`]: data },
    })
    return { user, onPick, ...view }
  }

  const machineSelect = () => screen.getByRole('combobox', { name: 'Станок' })
  const dateSelect = () => screen.getByRole('combobox', { name: 'Дата смены' })
  const options = (el: HTMLElement) =>
    within(el)
      .getAllByRole('option')
      .map((o) => o.textContent)

  it('станки — без повторов и по порядку; даты — только текущего станка, по порядку', async () => {
    renderPicker()
    await screen.findByRole('option', { name: 'TPA-02' })
    expect(options(machineSelect())).toEqual(['TPA-01', 'TPA-02'])
    expect(options(dateSelect())).toEqual(['1 ноября 2026 г.', '2 ноября 2026 г.'])
    expect(machineSelect()).toHaveValue('TPA-01')
    expect(dateSelect()).toHaveValue('2026-11-01')
  })

  it('смена даты выбирает существующую смену этого станка', async () => {
    const { user, onPick } = renderPicker()
    await screen.findByRole('option', { name: '2 ноября 2026 г.' })
    await user.selectOptions(dateSelect(), '2 ноября 2026 г.')
    expect(onPick).toHaveBeenCalledWith('a-02')
  })

  it('смена станка сохраняет дату, если на нём есть смена в этот день', async () => {
    const { user, onPick } = renderPicker()
    await screen.findByRole('option', { name: 'TPA-02' })
    await user.selectOptions(machineSelect(), 'TPA-02')
    expect(onPick).toHaveBeenCalledWith('b-01')
  })

  it('на новом станке нет этой даты — берётся его первая смена, адрес не собирается из догадок', async () => {
    const twoDays = [shifts[0], makeShift({ id: 'b-05', machine: 'TPA-02', date: '2026-11-05' })]
    const { user, onPick } = renderPicker('training-01', reply({ data: twoDays }))
    await screen.findByRole('option', { name: 'TPA-02' })
    await user.selectOptions(machineSelect(), 'TPA-02')
    expect(onPick).toHaveBeenCalledWith('b-05')
  })

  it('источник — плашка с названием из разрешений; неизвестный — своим кодом', async () => {
    const first = renderPicker('plant-import')
    expect(await screen.findByTitle('Источник данных')).toHaveTextContent('Импорт CSV цеха')
    await waitFor(() => expect(first.fetch.callsTo('GET', SHIFTS)[0].url).toBe(`${SHIFTS}?source=plant-import`))
    first.unmount()

    renderPicker('lab-42')
    await waitFor(() => expect(screen.getByTitle('Источник данных')).toHaveTextContent('lab-42'))
  })

  it('пока список не загружен или не загрузился — пустые списки, без падения', async () => {
    const { fetch } = renderPicker('training-01', errorReply(500, 'error', 'Сбой'))
    await waitFor(() => expect(fetch.callsTo('GET', SHIFTS)).toHaveLength(1))
    expect(within(machineSelect()).queryAllByRole('option')).toEqual([])
  })
})

describe('ShiftsPage: сравнение смен (экран 02)', () => {
  const ORG = '/api/v1/organizations/demo'
  const s01 = makeShift()
  const s02 = makeShift({ id: 'shift-s02', external_id: 'S02', date: '2026-11-02' })
  const s03 = incompleteShift()
  const analyses = {
    [`GET ${ORG}/shifts/shift-s01/analysis`]: reply(makeAnalysis()),
    [`GET ${ORG}/shifts/shift-s02/analysis`]: reply(
      makeAnalysis({ context: { ...makeAnalysis().context, shift_id: 'shift-s02', shift: 'S02' } }),
    ),
    [`GET ${ORG}/shifts/shift-s03/analysis`]: reply(
      makeAnalysis({
        context: { ...makeAnalysis().context, shift_id: 'shift-s03', shift: 'S03' },
        metrics: makeMetrics({ oee: 0.8 }),
      }),
    ),
  }
  const render = (route = '/shifts?source=training-01') => {
    const user = userEvent.setup()
    const view = renderApp(route, { routes: { [`GET ${SHIFTS}`]: reply({ data: [s01, s02, s03] }), ...analyses } })
    return { user, ...view }
  }
  const box = (shift: string) => screen.getByRole('checkbox', { name: new RegExp(`^Сравнить ${shift} `) })
  const location = () => screen.getByTestId('location')

  it('«Сравнить» доступно от двух выбранных; флажок не открывает смену', async () => {
    const { user } = render()
    await screen.findByRole('row', { name: /S01/ })
    const compare = screen.getByRole('button', { name: 'Сравнить' })
    expect(compare).toBeDisabled()
    await user.click(box('S01'))
    expect(location()).toHaveTextContent('/shifts?source=training-01&cmp=shift-s01')
    expect(compare).toBeDisabled()
    await user.click(box('S02'))
    expect(compare).toBeEnabled()
    expect(screen.getByText('Для сравнения выбрано 2 · от 2 до 4')).toBeInTheDocument()
    // третья и четвёртая смены ещё доступны
    expect(box('S03')).toBeEnabled()
    await user.click(box('S03'))
    expect(screen.getByText('Для сравнения выбрано 3 · от 2 до 4')).toBeInTheDocument()
    await user.click(box('S01'))
    expect(location()).toHaveTextContent('cmp=shift-s02%2Cshift-s03')
  })

  it('пятую смену отметить нельзя, пока не снята одна из четырёх', async () => {
    const extra = [4, 5].map((n) => makeShift({ id: `shift-s0${n}`, external_id: `S0${n}`, date: `2026-11-0${n}` }))
    renderApp('/shifts?source=training-01&cmp=shift-s01,shift-s02,shift-s03,shift-s04', {
      routes: { [`GET ${SHIFTS}`]: reply({ data: [s01, s02, s03, ...extra] }), ...analyses },
    })
    await screen.findByRole('row', { name: /S05/ })
    expect(screen.getByText('Для сравнения выбрано 4 · от 2 до 4')).toBeInTheDocument()
    expect(box('S05')).toBeDisabled()
    expect(box('S04')).toBeEnabled()
  })

  it('два быстрых клика до перерисовки: первая отметка не теряется', async () => {
    render()
    await screen.findByRole('row', { name: /S01/ })
    // оба клика в одном act: второй обработчик срабатывает раньше, чем адрес после первого дойдёт до экрана
    act(() => {
      fireEvent.click(box('S01'))
      fireEvent.click(box('S02'))
    })
    expect(location()).toHaveTextContent('cmp=shift-s01%2Cshift-s02')
  })

  it('«Сравнить» открывает окно с показателями обеих смен; заголовок столбца ведёт на смену', async () => {
    const { user, fetch } = render('/shifts?source=training-01&cmp=shift-s01,shift-s02')
    await user.click(await screen.findByRole('button', { name: 'Сравнить' }))
    const panel = await screen.findByRole('dialog', { name: 'Сравнение смен' })
    expect(await within(panel).findByText('OEE')).toBeInTheDocument()
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/analysis`)).toHaveLength(1)
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s02/analysis`)).toHaveLength(1)
    await user.click(within(panel).getByRole('button', { name: /S02/ }))
    expect(location()).toHaveTextContent('/shifts/shift-s02?source=training-01')
  })

  it('смена выбора закрывает окно: старый результат не подписывается новыми названиями', async () => {
    const { user } = render('/shifts?source=training-01&cmp=shift-s01,shift-s02')
    await user.click(await screen.findByRole('button', { name: 'Сравнить' }))
    await screen.findByRole('dialog', { name: 'Сравнение смен' })
    await user.click(box('S02'))
    expect(screen.queryByRole('dialog', { name: 'Сравнение смен' })).toBeNull()
  })

  it('три смены: три запроса разбора, три столбца; у второй и третьей — изменение к первой', async () => {
    const { user, fetch } = render('/shifts?source=training-01&cmp=shift-s01,shift-s02,shift-s03')
    await user.click(await screen.findByRole('button', { name: 'Сравнить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Сравнение смен' })
    const oee = (await within(dialog).findByRole('cell', { name: 'OEE' })).closest('tr')!
    for (const id of ['shift-s01', 'shift-s02', 'shift-s03']) {
      expect(fetch.callsTo('GET', `${ORG}/shifts/${id}/analysis`)).toHaveLength(1)
    }
    const cells = within(oee).getAllByRole('cell')
    expect(cells).toHaveLength(4)
    // S02 с тем же OEE — «=» без цвета; S03 с 80,0% — рост на 4,0 п.п., зелёным
    expect(cells[2]).toHaveTextContent('76,0% (=без изменений)')
    expect(cells[3]).toHaveTextContent('80,0% (▲больше на 4,0 п.п.)')
    expect(cells[3].querySelector('.delta')).toHaveClass('good')
    expect(within(dialog).getByText(/В скобках — изменение к первой смене/)).toBeInTheDocument()
  })

  it('«Закрыть» убирает окно, но выбор пары остаётся — «Сравнить» открывает его снова', async () => {
    const { user } = render('/shifts?source=training-01&cmp=shift-s01,shift-s02')
    await user.click(await screen.findByRole('button', { name: 'Сравнить' }))
    const dialog = await screen.findByRole('dialog', { name: 'Сравнение смен' })
    expect(dialog.tagName).toBe('DIALOG')
    expect(await within(dialog).findByText('OEE')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog', { name: 'Сравнение смен' })).toBeNull()
    expect(location()).toHaveTextContent('cmp=shift-s01,shift-s02')
    expect(box('S01')).toBeChecked()
    expect(box('S02')).toBeChecked()
    await user.click(screen.getByRole('button', { name: 'Сравнить' }))
    expect(await screen.findByRole('dialog', { name: 'Сравнение смен' })).toBeInTheDocument()
  })

  it('ошибка загрузки одной из смен — текст ошибки в окне, «Закрыть» закрывает', async () => {
    const user = userEvent.setup()
    renderApp('/shifts?source=training-01&cmp=shift-s01,shift-s02', {
      routes: {
        [`GET ${SHIFTS}`]: reply({ data: [s01, s02] }),
        ...analyses,
        [`GET ${ORG}/shifts/shift-s02/analysis`]: errorReply(404, 'not_found', 'нет'),
      },
    })
    await user.click(await screen.findByRole('button', { name: 'Сравнить' }))
    const panel = await screen.findByRole('dialog', { name: 'Сравнение смен' })
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Объект не найден или недоступен')
    await user.click(within(panel).getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog', { name: 'Сравнение смен' })).toBeNull()
  })
})
