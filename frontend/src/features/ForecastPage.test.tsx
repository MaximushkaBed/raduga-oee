/**
 * Экран 07 «Прогноз» (`/forecasts/:id`) и список прогнозов (`/forecasts`). Правила: выпущенный прогноз
 * показывается как есть, факт и ошибка до проверки неизвестны («—», не 0), неполная целевая смена —
 * «Проверка отложена», а не ошибка, посчитанная по нулю; «Исходные наблюдения» — с отсечкой на момент выпуска.
 */
import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockReply } from '../test/test-utils'
import { deferred, evaluated, forecastFor, makeForecastDetail } from '../test/data/forecast'
import { makeScenarioRun } from '../test/data/scenarios'
import { makeForecastView } from '../test/fixtures'
import type { ForecastInfo, RunInfo } from '../shared/types'

const ORG = '/api/v1/organizations/demo'
const caps = makeCaps(['production.read', 'scenarios.read'])

/** Пример экрана 07: прогноз на D15 проверен (факт 1 298, ошибка 32), на D16 и D17 — ожидаются. */
const fc15 = forecastFor(15, { evaluation: evaluated(1298, 1330, true), target_shift_id: 'shift-d15' })
const fc16 = forecastFor(16, { predicted_good: 1320, range_low: 1230, range_high: 1410 })
const fc17 = forecastFor(17, { predicted_good: 1310, range_low: 1220, range_high: 1400 })

function renderForecast(forecast: ForecastInfo, forecasts: ForecastInfo[] = [forecast], run?: RunInfo) {
  return renderApp(`/forecasts/${forecast.id}`, {
    caps,
    routes: { [`GET ${ORG}/forecasts/${forecast.id}`]: reply(makeForecastDetail(forecast, { forecasts }, run)) },
  })
}

/** Значение пункта «Проверка прогноза» по его подписи. */
const check = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling as HTMLElement

/** Ячейки строки таблицы прогнозов по смене; неразрывные пробелы — как обычные. */
function tableRow(shift: string) {
  const row = screen.getByRole('link', { name: new RegExp(`^${shift} ·`) }).closest('tr')!
  return within(row)
    .getAllByRole('cell')
    .map((c) => (c.textContent ?? '').replace(/\s/g, ' '))
}

describe('ForecastPage: выпущенный прогноз и его проверка', () => {
  it('прогноз, проверка по факту и счётчики — числа с сервера', async () => {
    renderForecast(fc15, [fc15, fc16, fc17])
    expect(await screen.findByRole('heading', { name: 'Прогноз', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Постепенное замедление · TPA-01', { selector: '.subtitle' })).toBeInTheDocument()
    expect(screen.getByText('День 15 из 21')).toBeInTheDocument()
    expect(screen.getByText('Пауза')).toBeInTheDocument()

    expect(screen.getByText('Прогноз выпущен').nextElementSibling).toHaveTextContent('14 нояб., 16:00')
    expect(screen.getByText('Смена', { selector: '.kpi-label' }).nextElementSibling).toHaveTextContent(
      '15 ноября 2026 г.',
    )
    expect(screen.getByText('D15, задание 1 500')).toBeInTheDocument()
    expect(screen.getByText('Прогноз выпуска').nextElementSibling).toHaveTextContent('1 330 шт')

    expect(check('Прогноз')).toHaveTextContent('1 330 шт')
    expect(check('Факт')).toHaveTextContent('1 298 шт')
    expect(check('Ошибка')).toHaveTextContent('32 шт')
    expect(check('Диапазон')).toHaveTextContent('1 240–1 420 шт')
    expect(check('Результат')).toHaveTextContent('✓ В диапазоне')
    expect(screen.getByText('1 проверен')).toBeInTheDocument()
    expect(screen.getByText('2 ожидают')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Годные изделия по сменам: наблюдения и прогноз' })).toBeInTheDocument()
  })

  it('таблица прогнозов: каждая строка — отдельный выпущенный прогноз; у непроверенных факт и ошибка — «—»', async () => {
    renderForecast(fc15, [fc15, fc16, fc17])
    await screen.findByRole('heading', { name: 'Прогнозы по сменам' })
    expect(tableRow('D15')).toEqual([
      'D15 · 15.11',
      '14 нояб., 16:00',
      '1 330',
      '1 240–1 420',
      '1 298',
      '32',
      ' Проверен, в диапазоне',
    ])
    expect(tableRow('D16')).toEqual(['D16 · 16.11', '15 нояб., 16:00', '1 320', '1 230–1 410', '—', '—', ' Ожидается'])
    // открытый прогноз выделен в таблице
    expect(screen.getByRole('link', { name: 'D15 · 15.11' }).closest('tr')).toHaveClass('row-selected')
    expect(screen.getByRole('link', { name: 'D16 · 16.11' })).toHaveAttribute('href', '/forecasts/fc-16')
  })

  it('прогноз ещё не проверен — факт и ошибка неизвестны («—», не 0), результат «ожидается»', async () => {
    renderForecast(fc16, [fc15, fc16, fc17])
    await screen.findByText('Проверка прогноза')
    expect(check('Факт')).toHaveTextContent(/^—$/)
    expect(check('Ошибка')).toHaveTextContent(/^—$/)
    expect(check('Результат')).toHaveTextContent('ожидается')
    expect(screen.getByText('Результат смены появится после её окончания')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Открыть результат смены/ })).not.toBeInTheDocument()
  })

  it('честный ноль годных — «0 шт», а не «—»: ноль известен, это не «нет данных»', async () => {
    const zero = forecastFor(15, { evaluation: evaluated(0, 1330, false) })
    renderForecast(zero)
    await screen.findByText('Проверка прогноза')
    expect(check('Факт')).toHaveTextContent('0 шт')
    expect(check('Ошибка')).toHaveTextContent('1 330 шт')
    expect(check('Результат')).toHaveTextContent('Вне диапазона')
    expect(tableRow('D15')).toContain(' Проверен, вне диапазона')
  })

  it('неполная целевая смена — «Проверка отложена», без факта и ошибки; в счётчик проверенных не входит', async () => {
    const def15 = forecastFor(15, { evaluation: deferred() })
    renderForecast(def15, [def15, fc16])
    await screen.findByText('Проверка прогноза')
    expect(check('Результат')).toHaveTextContent('Проверка отложена: данные неполные')
    expect(check('Факт')).toHaveTextContent(/^—$/)
    expect(check('Ошибка')).toHaveTextContent(/^—$/)
    expect(tableRow('D15').slice(4)).toEqual(['—', '—', ' Отложен: данные неполные'])
    // отложенная проверка — не проверка и не ожидание
    expect(screen.getByText('0 проверено')).toBeInTheDocument()
    expect(screen.getByText('1 ожидает')).toBeInTheDocument()
  })

  it('основание прогноза и исключённые неполные смены; один результат не выдаётся за точность модели', async () => {
    renderForecast(
      forecastFor(15, {
        basis: {
          method: 'Linear_Trend',
          inputs: ['D11', 'D12', 'D14'],
          slope_per_shift: -8,
          residual_sd: 35,
          excluded_incomplete: ['D13'],
        },
      }),
    )
    const box = await screen.findByText(/Прогноз не изменялся после поступления новых фактов/)
    expect(box).toHaveTextContent(
      'Прогноз не изменялся после поступления новых фактов. Основание: linear_trend (D11, D12, D14). ' +
        'Исключены неполные: D13. Один проверенный результат — не точность модели.',
    )
  })

  it('без исключённых смен — без фразы «Исключены неполные»', async () => {
    renderForecast(fc15)
    const box = await screen.findByText(/Прогноз не изменялся/)
    expect(box).not.toHaveTextContent('Исключены неполные')
  })

  it('«Исходные наблюдения» — смены прогона с отсечкой на момент выпуска; ссылки на результат смены и симуляцию', async () => {
    renderForecast(fc15)
    const link = await screen.findByRole('link', { name: /Исходные наблюдения/ })
    const url = new URL(link.getAttribute('href')!, 'http://localhost')
    expect(url.pathname).toBe('/shifts')
    expect(url.searchParams.get('source')).toBe('scn-run-s')
    expect(url.searchParams.get('until')).toBe(fc15.cutoff)
    expect(screen.getByText('История до 14 нояб., 16:00')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Открыть результат смены/ })).toHaveAttribute(
      'href',
      '/shifts/shift-d15?source=scn-run-s',
    )
    for (const l of screen.getAllByRole('link', { name: /К симуляции/ }))
      expect(l).toHaveAttribute('href', '/scenarios/runs/run-s')
  })

  it.each([
    ['running', 'Идёт'],
    ['completed', 'Сценарий завершён'],
    ['failed', 'Ошибка'],
  ] as const)('статус прогона %s — «%s»', async (status, text) => {
    renderForecast(fc15, [fc15], makeScenarioRun({ status }, { day_now: 15 }))
    const head = (await screen.findByText('День 15 из 21')).parentElement!
    expect(within(head).getByText(text)).toBeInTheDocument()
  })

  it('прогноз не найден или вне области — общий текст 404', async () => {
    renderApp('/forecasts/fc-x', {
      caps,
      routes: { [`GET ${ORG}/forecasts/fc-x`]: errorReply(404, 'not_found', 'Прогноз не найден.') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
  })
})

const OUTLOOK = {
  source: 'training-01',
  machine: null,
  machines: [
    {
      machine: 'TPA-01',
      product: 'Корпус',
      history: [
        { shift: 'S01', shift_id: 'a', date: '2026-11-01', complete: true, good: 1368, target_good: 1500 },
        { shift: 'S03', shift_id: 'b', date: '2026-11-02', complete: false, good: 900, target_good: 1500 },
        { shift: 'S05', shift_id: 'c', date: '2026-11-03', complete: true, good: 1400, target_good: 1500 },
      ],
      next: { date: '2026-11-04', start: '', end: '', target_good: 1500, assumed: true },
      forecast: {
        predicted_good: 1420,
        plan_delta_good: -80,
        range_low: 1380,
        range_high: 1460,
        n_observations: 3,
        fulfillment: 0.9467,
        fulfillment_low: 0.92,
        fulfillment_high: 0.9733,
        slope_per_shift: 16,
        inputs: ['S01', 'S05'],
        excluded_incomplete: ['S03'],
        model: 'baseline-trend-v1',
      },
      reason: null,
    },
  ],
}

describe('ForecastsPage: прогноз последнего прогона и прогнозы всех прогонов', () => {
  function renderList(body: MockReply, extra: Record<string, MockReply> = {}) {
    return renderApp('/forecasts', {
      caps,
      routes: { [`GET ${ORG}/forecasts`]: body, [`GET ${ORG}/outlook`]: reply(OUTLOOK), ...extra },
    })
  }

  it('вверху — прогноз станка по его фактическим сменам; план следующей смены подписан как допущение', async () => {
    renderList(reply({ data: [] }))
    const card = await screen.findByRole('article', { name: 'Прогноз TPA-01' })
    expect(card).toHaveTextContent('1 420 шт.')
    expect(card).toHaveTextContent('На 80 шт. ниже плана')
    expect(card).toHaveTextContent('1 380')
    expect(card).toHaveTextContent('1 460')
    expect(screen.getByText(/План принят по последней смене/)).toBeInTheDocument()
    expect(within(card).getByRole('link', { name: /История станка/ })).toHaveAttribute(
      'href',
      '/machines/TPA-01?source=training-01',
    )
    fireEvent.click(screen.getByText('Подробный прогноз по сменам'))
    const table = await screen.findByRole('table', { name: 'Прогноз выпуска по станкам' })
    expect(table).toHaveTextContent('1 420')
    expect(table).toHaveTextContent('1 380–1 460')
    expect(table).toHaveTextContent('Ниже задания')
    expect(screen.getByText(/принято задание последней смены/)).toBeVisible()
    const chart = screen.getByRole('region', { name: 'Выпуск по сменам TPA-01' })
    fireEvent.focus(within(chart).getByRole('button', { name: /S03/ }))
    expect(chart).toHaveTextContent('Только учтённая часть выпуска')
    // сценарии — отдельно и с пояснением, что это не прогноз станка
    expect(screen.getByRole('heading', { name: 'Что если: сценарии' })).toBeInTheDocument()
  })

  it('показывает причину при нехватке смен и историю станка', async () => {
    const machine = { ...OUTLOOK.machines[0], forecast: null, reason: 'Мало полных смен.' }
    renderList(reply({ data: [] }), { [`GET ${ORG}/outlook`]: reply({ ...OUTLOOK, machines: [machine] }) })
    const card = await screen.findByRole('article', { name: 'Прогноз TPA-01' })
    expect(card).toHaveTextContent('Мало полных смен.')
    expect(within(card).queryByText('Ожидаемый выпуск годных')).toBeNull()
    expect(within(card).getByRole('link', { name: /История станка/ })).toBeVisible()
  })

  it('показывает прогноз без сравнения, когда задание равно нулю', async () => {
    const base = OUTLOOK.machines[0]
    const machine = {
      ...base,
      next: { ...base.next, target_good: 0 },
      forecast: { ...base.forecast, plan_delta_good: null, fulfillment: null },
    }
    renderList(reply({ data: [] }), { [`GET ${ORG}/outlook`]: reply({ ...OUTLOOK, machines: [machine] }) })
    const card = await screen.findByRole('article', { name: 'Прогноз TPA-01' })
    expect(card).toHaveTextContent('1 420 шт.')
    expect(card).toHaveTextContent('План 0 шт. · сравнение недоступно')
    expect(within(card).queryByText('По плану')).toBeNull()
  })

  it('вверху — последний прогон: прогноз на следующую смену и счётчики проверки из summary API', async () => {
    const run = makeScenarioRun({ status: 'completed' })
    renderList(reply({ data: [{ run, forecasts: [fc15, fc16, fc17] }] }), {
      [`GET ${ORG}/runs/${run.id}/forecast-view`]: reply(
        makeForecastView({
          forecasts: [fc15, fc16, fc17],
          current: fc16,
          summary: { issued: 3, evaluated: 1, in_range: 1, deferred: 0, pending: 2, mean_abs_error: 32 },
        }),
      ),
    })
    const block = (await screen.findByRole('heading', { name: 'Постепенное замедление', level: 2 })).closest('section')!
    const kpi = (label: string) =>
      within(block).getByText(label, { selector: '.kpi-label' }).nextElementSibling as HTMLElement
    expect(await within(block).findByText('Прогноз на D16', { selector: '.kpi-label' })).toBeInTheDocument()
    expect(kpi('Прогноз на D16').textContent?.replace(/\s/g, ' ')).toBe('1 320 шт')
    expect(kpi('Проверено')).toHaveTextContent('1')
    expect(kpi('В диапазоне')).toHaveTextContent('1')
    expect(kpi('Ожидают')).toHaveTextContent('2')
    expect(within(block).getByText('Сценарий завершён', { selector: '.tone-pill' })).toBeInTheDocument()
    expect(
      within(block).getByRole('img', { name: 'Годные изделия по сменам: наблюдения и прогноз' }),
    ).toBeInTheDocument()
    expect(within(block).getByRole('link', { name: /К симуляции/ })).toHaveAttribute(
      'href',
      `/scenarios/runs/${run.id}`,
    )
    // создание сценария — во вкладке «Сценарии», не здесь
    expect(screen.queryByRole('link', { name: /Новый сценарий/ })).not.toBeInTheDocument()
    expect(screen.getByText('Сколько годных ожидается в следующую смену и сбылся ли прогноз')).toBeInTheDocument()
  })

  it('прогон идёт, истории мало — честно пишем, когда появится прогноз; ниже панели прогонов', async () => {
    const running = makeScenarioRun({ id: 'run-2', source: { slug: 'scn-run-2', title: 'Сценарий · прогон 2' } })
    renderList(
      reply({
        data: [
          { run: running, forecasts: [] },
          {
            run: makeScenarioRun({ status: 'completed' }),
            forecasts: [fc15, fc16, forecastFor(17, { evaluation: deferred() })],
          },
        ],
      }),
      { [`GET ${ORG}/runs/run-2/forecast-view`]: reply(makeForecastView({ history_needed: 2 })) },
    )
    // идущий прогон важнее завершённого с прогнозами: его прогноз меняется на глазах
    const block = (await screen.findByRole('heading', { name: 'Постепенное замедление', level: 2 })).closest('section')!
    expect(await within(block).findByText('Прогноз появится после трёх полных смен прогона')).toBeInTheDocument()
    expect(within(block).getByRole('link', { name: /К симуляции/ })).toHaveAttribute('href', '/scenarios/runs/run-2')

    expect(tableRow('D15').at(-1)).toBe(' Проверен, в диапазоне')
    expect(tableRow('D16').at(-1)).toBe(' Ожидается')
    expect(tableRow('D17').slice(4)).toEqual(['—', '—', ' Отложен: данные неполные'])
    const panel2 = screen
      .getByRole('heading', { name: 'Постепенное замедление · Сценарий · прогон 2' })
      .closest('section')!
    expect(within(panel2).getByText('Прогноз появится после трёх полных смен прогона.')).toBeInTheDocument()
  })

  it('прогонов нет — пустое состояние ведёт в «Сценарии», кнопки нового сценария нет', async () => {
    renderList(reply({ data: [] }))
    expect(await screen.findByRole('heading', { name: 'Сценариев с прогнозом пока нет' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Перейти к сценариям' })).toHaveAttribute('href', '/scenarios')
    expect(screen.queryByRole('link', { name: /Новый сценарий/ })).not.toBeInTheDocument()
  })

  it('ошибка загрузки — текст сервера', async () => {
    renderList(errorReply(500, 'error', 'База недоступна.'))
    expect(await screen.findByRole('alert')).toHaveTextContent('База недоступна.')
    expect(await screen.findByRole('article', { name: 'Прогноз TPA-01' })).toHaveTextContent('1 420 шт.')
  })
})
