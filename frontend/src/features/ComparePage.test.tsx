/**
 * Экран 11 «Что, если убрать замедления?» — `/scenarios/compare?source=…&shift=…[&target=…]`.
 * Главное правило (приёмка D12): расчёт «без замедлений» при фиксированной доле брака делает сервер,
 * интерфейс только показывает его числа рядом с исходной сменой и округляет их, но не пересчитывает.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockHandler } from '../test/test-utils'
import { makeBaseline, makeComparison, type Comparison } from '../test/data/scenarios'

const ORG = '/api/v1/organizations/demo'
const caps = makeCaps(['production.read', 'scenarios.read', 'scenarios.create'])
const ROUTE = '/scenarios/compare?source=training-01&shift=shift-s01'

function renderCompare(handler: MockHandler = reply(makeComparison()), route = ROUTE) {
  const user = userEvent.setup()
  const r = renderApp(route, {
    caps,
    routes: {
      [`POST ${ORG}/scenario-comparisons`]: handler,
      [`GET ${ORG}/machines/TPA-01/baseline`]: reply(makeBaseline()),
    },
  })
  const bodies = () => r.fetch.callsTo('POST', `${ORG}/scenario-comparisons`).map((c) => c.body)
  return { user, bodies, ...r }
}

/** Строка таблицы сравнения: [показатель, смена, без замедлений]; неразрывные пробелы — как обычные. */
function cmpRow(label: string) {
  const row = screen.getByRole('cell', { name: label }).closest('tr')!
  return within(row)
    .getAllByRole('cell')
    .map((c) => (c.textContent ?? '').replace(/\s/g, ' '))
}

const kept = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling

describe('ComparePage: данные расчёта', () => {
  it('запрос — смена из адреса; без ?target= — null, сервер возьмёт идеальный цикл', async () => {
    const { bodies } = renderCompare()
    await screen.findByRole('heading', { name: 'Что, если убрать замедления?' })
    expect(bodies()).toEqual([{ shift_id: 'shift-s01', target_cycle_s: null }])
  })

  it('D12: годные 1 368 → 1 520, выполнение, OEE 84,4%, остановки и доля брака не меняются, +152', async () => {
    renderCompare()
    await screen.findByRole('heading', { name: 'Что, если убрать замедления?' })
    expect(screen.getByText(/Расчётный сценарий · S01 · TPA-01/)).toHaveTextContent('Учебный набор')
    expect(cmpRow('Годные изделия')).toEqual(['Годные изделия', '1 368', '1 520'])
    expect(cmpRow('Выполнение задания')).toEqual(['Выполнение задания', '91,2%', '101,3%'])
    expect(cmpRow('OEE')).toEqual(['OEE', '76,0%', '84,4%'])
    expect(cmpRow('Остановки')).toEqual(['Остановки', '50 мин', '50 мин'])
    expect(cmpRow('Доля брака')).toEqual(['Доля брака', '5%', '5%'])
    expect(screen.getByText('+152 годных изделия')).toBeInTheDocument()
    expect(screen.getByText('При неизменных остановках и доле брака')).toBeInTheDocument()
    expect(screen.getByText('План').parentElement).toHaveTextContent('План 1 500 шт')
    expect(screen.getByText(/Фактический результат может отличаться/)).toBeInTheDocument()
  })

  it('«Что сохраняем»: плановое время, работа, идеальный цикл, гнёзда, доля брака — из ответа', async () => {
    renderCompare()
    await screen.findByRole('heading', { name: 'Что сохраняем' })
    expect(kept('Плановое время')).toHaveTextContent('450 мин')
    expect(kept('Работа')).toHaveTextContent('400 мин')
    expect(kept('Идеальный цикл')).toHaveTextContent('30 с')
    expect(kept('Гнёзда')).toHaveTextContent('2')
    expect(kept('Доля брака')).toHaveTextContent('5%')
  })

  it('числа берутся с сервера как есть: интерфейс не выводит прирост и долю брака из других полей', async () => {
    // Ответ намеренно «несогласован»: прирост не равен разнице годных, доля брака не равна rejected/produced.
    // Если бы интерфейс считал сам, он показал бы +100 и 10%; правильно — показать то, что прислал сервер.
    const c = makeComparison({ delta_good: 151.6, kept: { ...makeComparison().kept, reject_rate: 0.05 } })
    c.scenario = { ...c.scenario, good: 1468, produced: 1600, rejected: 160, reject_rate: 0.05 }
    renderCompare(reply(c))
    expect(await screen.findByText('+152 годных изделия')).toBeInTheDocument()
    expect(cmpRow('Годные изделия')).toEqual(['Годные изделия', '1 368', '1 468'])
    expect(cmpRow('Доля брака')).toEqual(['Доля брака', '5%', '5%'])
    expect(kept('Доля брака')).toHaveTextContent('5%')
  })

  it('дробные количества расчёта только округляются при показе', async () => {
    const c = makeComparison({ delta_good: 151.6 })
    c.scenario = { ...c.scenario, good: 1519.6, fulfillment: 1519.6 / 1500, oee: 0.84422 }
    renderCompare(reply(c))
    expect(await screen.findByText('+152 годных изделия')).toBeInTheDocument()
    expect(cmpRow('Годные изделия')[2]).toBe('1 520')
    expect(cmpRow('OEE')[2]).toBe('84,4%')
  })

  it('неизвестное значение исходной смены — «—», а не 0', async () => {
    const c = makeComparison()
    c.original = { ...c.original, fulfillment: null }
    c.scenario = { ...c.scenario, fulfillment: null }
    renderCompare(reply(c))
    await screen.findByRole('heading', { name: 'Что, если убрать замедления?' })
    expect(cmpRow('Выполнение задания')).toEqual(['Выполнение задания', '—', '—'])
  })

  it('отрицательный прирост — без знака «+»', async () => {
    renderCompare(reply(makeComparison({ delta_good: -12 })))
    expect(await screen.findByText('-12 годных изделий')).toBeInTheDocument()
  })

  it('источник не из списка организации — показывается его slug', async () => {
    const c: Comparison = makeComparison()
    c.shift = { ...c.shift, source: 'emu-run-1' }
    renderCompare(reply(c))
    expect(await screen.findByText(/Расчётный сценарий · S01 · TPA-01/)).toHaveTextContent('emu-run-1')
  })

  it('расчёт невозможен (неполная смена) — текст сервера', async () => {
    renderCompare(
      errorReply(422, 'incomplete_shift', 'Смена с неполными данными: расчёт «без замедлений» не выполняется.'),
    )
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Смена с неполными данными: расчёт «без замедлений» не выполняется.',
    )
  })
})

describe('ComparePage: изменение условия', () => {
  it('целевой цикл выбирается только в режиме правки; варианты — от идеального до медленного с шагом 1 с', async () => {
    const { user } = renderCompare()
    const select = await screen.findByRole('combobox', { name: 'Целевой цикл' })
    expect(select).toBeDisabled()
    expect(select).toHaveValue('30')
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(Array.from({ length: 11 }, (_, i) => `${30 + i} с`))
    expect(screen.getByText('40 с', { selector: '.chip-ro' })).toBeInTheDocument()
    expect(screen.getByText('на 3 участках замедления')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '✎ Изменить условия' }))
    expect(select).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '✎ Готово' }))
    expect(select).toBeDisabled()
  })

  it('выбор цикла — в адрес (?target=) и новый запрос; на экране — новые числа сервера', async () => {
    const { user, bodies } = renderCompare((req) => {
      const t = (req.body as { target_cycle_s: number | null }).target_cycle_s
      if (t === 35) {
        const c = makeComparison({ condition: { ...makeComparison().condition, target_cycle_s: 35 }, delta_good: 70 })
        c.scenario = { ...c.scenario, good: 1438 }
        return reply(c)
      }
      return reply(makeComparison())
    })
    await user.click(await screen.findByRole('button', { name: '✎ Изменить условия' }))
    await user.selectOptions(screen.getByRole('combobox', { name: 'Целевой цикл' }), '35')

    expect(await screen.findByText('+70 годных изделий')).toBeInTheDocument()
    expect(cmpRow('Годные изделия')).toEqual(['Годные изделия', '1 368', '1 438'])
    expect(screen.getByRole('combobox', { name: 'Целевой цикл' })).toHaveValue('35')
    expect(screen.getByRole('columnheader', { name: 'Цикл 35 с' })).toBeVisible()
    // выбор переживает перезагрузку и «назад»: он в адресе, остальные параметры сохранены
    const loc = new URL(screen.getByTestId('location').textContent!, 'http://localhost')
    expect(Object.fromEntries(loc.searchParams)).toEqual({ source: 'training-01', shift: 'shift-s01', target: '35' })
    expect(bodies().at(-1)).toEqual({ shift_id: 'shift-s01', target_cycle_s: 35 })
  })

  it('цикл из адреса уходит в запрос числом', async () => {
    const c = makeComparison({ condition: { ...makeComparison().condition, target_cycle_s: 33 } })
    const { bodies } = renderCompare(reply(c), `${ROUTE}&target=33`)
    expect(await screen.findByRole('combobox', { name: 'Целевой цикл' })).toHaveValue('33')
    expect(bodies()).toEqual([{ shift_id: 'shift-s01', target_cycle_s: 33 }])
  })
})

describe('ComparePage: переходы', () => {
  it('«К смене S01» и «Показать исходные данные» — обзор исходной смены в том же источнике', async () => {
    renderCompare()
    expect(await screen.findByRole('link', { name: /К смене S01/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
    expect(screen.getByRole('link', { name: /Показать исходные данные/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
  })

  it('«Создать сценарий на 21 день» открывает экран 05 со станком, названием и описанием условия', async () => {
    const { user } = renderCompare()
    await user.click(await screen.findByRole('link', { name: 'Создать сценарий на 21 день →' }))
    expect(await screen.findByRole('heading', { name: 'Новый сценарий', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Оборудование' })).toHaveValue('TPA-01')
    expect(screen.getByRole('textbox', { name: 'Название' })).toHaveValue('Постепенное замедление')
    expect(
      screen.getByDisplayValue('Как смена S01: участки замедления 40 с вместо 30 с, постепенный рост цикла.'),
    ).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('Цикл 30 с · 2 гнезда · задание 1500 шт')).toBeInTheDocument())
  })
})
