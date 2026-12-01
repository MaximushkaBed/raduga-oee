/**
 * Раздел «Сценарии» (`/scenarios`) и живой экран воспроизведения смены (`/scenarios/runs/:id`, `kind = 'replay'`):
 * списки сценариев и прогонов, запуск эмулятора, опрос прогона, команды и что уходит на сервер.
 *
 * Опрос (`shared/usePolling.ts`) — цепочка `setTimeout`, поэтому тесты опроса идут на фейковых таймерах.
 * `shouldAdvanceTime` нужен Testing Library: её `waitFor` ждёт на тех же таймерах. Из-за него фейковые часы
 * идут и сами, поэтому число запросов во время опроса проверяется снизу, а точно — только после остановки.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, sequence, type MockHandler, type MockReply } from '../test/test-utils'
import { at, makeAnalysis, makeMetrics } from '../test/fixtures'
import { makeRun, makeScenarioRow, makeScenarioRun, makeShiftSummary } from '../test/data/scenarios'
import type { Analysis, LiveMetrics, RunInfo } from '../shared/types'

const ORG = '/api/v1/organizations/demo'
const POLL_MS = 800
const caps = makeCaps(['production.read', 'scenarios.read', 'scenarios.create', 'runs.control_own'])
const readOnlyCaps = makeCaps(['production.read', 'scenarios.read'])

const templates = [
  makeShiftSummary({ id: 'shift-s02', external_id: 'S02', product: 'Крышка 28 мм' }),
  makeShiftSummary(),
]

function renderScenarios(
  opts: { caps?: typeof caps; runs?: RunInfo[] | MockReply; scenarios?: MockReply; shifts?: MockReply } = {},
) {
  const user = userEvent.setup()
  const runs = opts.runs ?? []
  const r = renderApp('/scenarios', {
    caps: opts.caps ?? caps,
    routes: {
      [`GET ${ORG}/shifts?source=training-01`]: opts.shifts ?? reply({ data: templates }),
      [`GET ${ORG}/runs`]: Array.isArray(runs) ? reply({ data: runs }) : runs,
      [`GET ${ORG}/scenarios`]: opts.scenarios ?? reply({ data: [makeScenarioRow()] }),
    },
  })
  return { user, ...r }
}

const live = (overrides: Partial<LiveMetrics> = {}): LiveMetrics => ({
  as_of: at('10:00:00'),
  planned_elapsed_seconds: 7200,
  unrecorded_seconds: 0,
  produced_cycles: 480,
  availability: 0.875,
  performance: 0.9,
  pace_units_per_hour: 240,
  current_state: 'STOP',
  current_state_since: at('09:40:00'),
  progress: 0.25,
  ...overrides,
})

/** Анализ идущей смены: итоги (брак, OEE) ещё неизвестны, есть только показатели «на сейчас». */
const openAnalysis = (): Analysis =>
  makeAnalysis({
    status: 'open',
    metrics: makeMetrics({
      complete: false,
      open: true,
      live: live(),
      run_seconds: 6300,
      rejected: null,
      good: null,
      quality: null,
      oee: null,
      fulfillment: null,
      shortfall: null,
    }),
  })

/**
 * Экран прогона на фейковых таймерах. `run` — ответ `GET /runs/run-1` (или обработчик, например `sequence`).
 */
function renderRun(run: MockHandler, opts: { analysis?: MockHandler; routes?: Record<string, MockHandler> } = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  const r = renderApp('/scenarios/runs/run-1', {
    caps,
    routes: {
      [`GET ${ORG}/runs/run-1`]: run,
      [`GET ${ORG}/shifts/shift-r1/analysis`]: opts.analysis ?? reply(openAnalysis()),
      ...opts.routes,
    },
  })
  const runGets = () => r.fetch.callsTo('GET', `${ORG}/runs/run-1`).length
  const analysisGets = () => r.fetch.callsTo('GET', `${ORG}/shifts/shift-r1/analysis`).length
  const commands = () => r.fetch.callsTo('POST', `${ORG}/runs/run-1/commands`).map((c) => c.body)
  return { user, runGets, analysisGets, commands, ...r }
}

/** Текст ячеек строки таблицы; неразрывные пробелы-разделители тысяч — как обычные. */
const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((c) => (c.textContent ?? '').replace(/\s/g, ' '))

/** Сверка «прогон ↔ исходная смена» с одинаковыми значениями по всем ключам. */
function comparison(overrides: Partial<Record<string, { replay: number | null; template: number | null }>> = {}) {
  const same = (v: number) => ({ replay: v, template: v })
  const keys = {
    produced: same(1440),
    rejected: same(72),
    good: same(1368),
    shortfall: same(132),
    run_seconds: same(24000),
    stop_seconds: same(3000),
    availability: same(0.8889),
    performance: same(0.9),
    quality: same(0.95),
    oee: same(0.76),
    ...overrides,
  } as Record<string, { replay: number | null; template: number | null }>
  const identical = Object.values(keys).every((k) => k.replay === k.template)
  return { keys, stop_events: { replay: 4, template: 4 }, identical }
}

describe('ScenariosPage: сценарии на несколько дней', () => {
  it('строка сценария: версия, отметка ИИ, условия одной строкой, автор, число прогонов, действия', async () => {
    renderScenarios()
    const row = (await screen.findByText('Постепенное замедление')).closest('tr')!
    expect(cellsOf(row)).toEqual([
      'Постепенное замедление версия 2 · с ИИ',
      'TPA-01',
      '21',
      'цикл до ×1.3, перебои сырья, пропуски связи, брак 5%',
      'Руководитель Демо',
      '3',
      'ЗапуститьИзменить условия',
    ])
    expect(within(row).getByRole('link', { name: 'Изменить условия' })).toHaveAttribute(
      'href',
      '/scenarios/new?draft=dr-1',
    )
    expect(screen.getByRole('link', { name: '+ Новый сценарий' })).toHaveAttribute('href', '/scenarios/new')
  })

  it('чужой черновик не редактируется; ручные условия без отметки ИИ', async () => {
    renderScenarios({ scenarios: reply({ data: [makeScenarioRow({ own_draft: false, effects_origin: 'manual' })] }) })
    const row = (await screen.findByText('Постепенное замедление')).closest('tr')!
    expect(within(row).queryByRole('link', { name: 'Изменить условия' })).not.toBeInTheDocument()
    expect(row).not.toHaveTextContent('с ИИ')
  })

  it('«Запустить» — прогон сценария на скорости ×5000, затем экран прогона', async () => {
    const { user, fetch } = renderScenarios()
    fetch.routes[`POST ${ORG}/scenarios/ver-1/runs`] = reply(makeScenarioRun({ id: 'run-7' }), 201)
    await user.click(await screen.findByRole('button', { name: 'Запустить' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-7'))
    expect(fetch.callsTo('POST', `${ORG}/scenarios/ver-1/runs`)[0].body).toEqual({ speed: 5000 })
  })

  it('ошибка запуска сценария — текст сервера, остаёмся в списке', async () => {
    const { user, fetch } = renderScenarios()
    fetch.routes[`POST ${ORG}/scenarios/ver-1/runs`] = errorReply(409, 'run_active', 'У вас уже идёт прогон.')
    await user.click(await screen.findByRole('button', { name: 'Запустить' }))
    expect(await screen.findByText('У вас уже идёт прогон.')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/scenarios$/)
  })

  it('сценариев нет: с правом создания — призыв создать первый', async () => {
    renderScenarios({ scenarios: reply({ data: [] }) })
    expect(await screen.findByText('Создайте первый сценарий.')).toBeInTheDocument()
  })

  it('без прав на создание и запуск — нет кнопок, только чтение', async () => {
    renderScenarios({ caps: readOnlyCaps, scenarios: reply({ data: [makeScenarioRow()] }) })
    await screen.findByText('Постепенное замедление')
    expect(screen.queryByRole('link', { name: '+ Новый сценарий' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Запустить' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Запустить эмулятор' })).not.toBeInTheDocument()
    expect(screen.getByText('Запускать прогоны могут мастер, руководитель и технолог.')).toBeInTheDocument()
  })

  it('без права создания и без сценариев — «Сценариев пока нет.»', async () => {
    renderScenarios({ caps: readOnlyCaps, scenarios: reply({ data: [] }) })
    expect(await screen.findByText('Сценариев пока нет.')).toBeInTheDocument()
  })
})

describe('ScenariosPage: эмулятор ТПА', () => {
  it('по умолчанию — S01 и ×600, даже если S01 не первая в списке; подсказка — сколько займёт смена', async () => {
    renderScenarios()
    const select = await screen.findByRole('combobox', { name: 'Смена-шаблон' })
    await waitFor(() => expect(select).toHaveValue('shift-s01'))
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['S02 · TPA-01 · Крышка 28 мм', 'S01 · TPA-01 · Крышка 38 мм'])
    const speeds = within(screen.getByRole('radiogroup', { name: 'Скорость' })).getAllByRole('radio')
    expect(speeds.map((s) => s.textContent)).toEqual(['×1', '×60', '×600', '×5000'])
    expect(screen.getByRole('radio', { name: '×600' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('смена ≈ 48 с')).toBeInTheDocument()
  })

  it('запуск: выбранная смена и скорость уходят в POST /runs, затем экран прогона', async () => {
    const { user, fetch } = renderScenarios()
    fetch.routes[`POST ${ORG}/runs`] = reply(makeRun({ id: 'run-5' }), 201)
    const select = await screen.findByRole('combobox', { name: 'Смена-шаблон' })
    await waitFor(() => expect(select).toHaveValue('shift-s01'))
    await user.selectOptions(select, 'shift-s02')
    await user.click(screen.getByRole('radio', { name: '×5000' }))
    expect(screen.getByRole('radio', { name: '×5000' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('смена ≈ 6 с')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Запустить эмулятор' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-5'))
    expect(fetch.callsTo('POST', `${ORG}/runs`)[0].body).toEqual({ template_shift_id: 'shift-s02', speed: 5000 })
  })

  it('в списке нет S01 — выбрана первая смена, и запустить её можно', async () => {
    const { user, fetch } = renderScenarios({ shifts: reply({ data: [templates[0]] }) })
    fetch.routes[`POST ${ORG}/runs`] = reply(makeRun({ id: 'run-5' }), 201)
    const button = await screen.findByRole('button', { name: 'Запустить эмулятор' })
    await waitFor(() => expect(button).toBeEnabled())
    await user.click(button)
    await waitFor(() => expect(fetch.callsTo('POST', `${ORG}/runs`)).toHaveLength(1))
    expect(fetch.callsTo('POST', `${ORG}/runs`)[0].body).toEqual({ template_shift_id: 'shift-s02', speed: 600 })
  })

  it('сбой шаблонов объяснён, после повтора можно запустить эмулятор', async () => {
    const { user, fetch } = renderScenarios({ shifts: errorReply(500, 'error', 'Сбой') })
    await screen.findByText('Постепенное замедление')
    expect(await screen.findByRole('alert')).toHaveTextContent('Сбой')
    expect(screen.queryByRole('button', { name: 'Запустить эмулятор' })).toBeNull()
    fetch.routes[`GET ${ORG}/shifts?source=training-01`] = reply({ data: templates })
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('button', { name: 'Запустить эмулятор' })).toBeEnabled()
  })

  it('ошибка запуска — текст сервера, кнопка снова доступна', async () => {
    const { user, fetch } = renderScenarios()
    fetch.routes[`POST ${ORG}/runs`] = errorReply(403, 'forbidden', 'Нет права на станок TPA-01.')
    const button = await screen.findByRole('button', { name: 'Запустить эмулятор' })
    await waitFor(() => expect(button).toBeEnabled())
    await user.click(button)
    expect(await screen.findByText('Нет права на станок TPA-01.')).toBeInTheDocument()
    expect(button).toBeEnabled()
    expect(button).toHaveTextContent('Запустить эмулятор')
  })
})

describe('ScenariosPage: прогоны', () => {
  it('таблица прогонов: вид запуска словами, что запущено, статус, виртуальное время с прогрессом, скорость, владелец', async () => {
    renderScenarios({
      runs: [makeRun(), makeScenarioRun({ status: 'completed', owner: 'ivanov', progress: 1 })],
    })
    const table = (await screen.findByRole('link', { name: 'Эмулятор · прогон 1' })).closest('table')!
    const rows = within(table).getAllByRole('row').slice(1)
    const text = rows.map(cellsOf)
    expect(text[0].slice(0, 7)).toEqual([
      'Эмулятор · прогон 1',
      'Повтор смены',
      'S01 · TPA-01',
      'Идёт',
      '10:00:00 (25%)',
      '×600',
      'manager',
    ])
    expect(text[1].slice(0, 7)).toEqual([
      'Сценарий · прогон s',
      'Сценарий',
      'Постепенное замедление · TPA-01',
      'Смена завершена',
      '16:00:00 (100%)',
      '×600',
      'ivanov',
    ])
  })

  it('клик по строке открывает живой экран прогона', async () => {
    const { user } = renderScenarios({ runs: [makeRun()] })
    const row = (await screen.findByRole('link', { name: 'Эмулятор · прогон 1' })).closest('tr')!
    await user.click(within(row).getByText('manager'))
    expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-1')
  })

  it('прогонов нет — так и сказано', async () => {
    renderScenarios({ runs: [] })
    expect(await screen.findByText('Прогонов ещё не было.')).toBeInTheDocument()
  })

  it('список прогонов не загрузился — ошибка видна, остальные панели работают', async () => {
    renderScenarios({ runs: errorReply(500, 'error', 'База недоступна.') })
    expect(await screen.findByRole('alert')).toHaveTextContent('База недоступна.')
    expect(await screen.findByText('Постепенное замедление')).toBeInTheDocument()
  })
})

describe('RunPage: живой экран воспроизведения', () => {
  it('шапка, виртуальные часы, прогресс, показатели «на сейчас» и лента', async () => {
    renderRun(
      reply(
        makeRun({
          feed: [
            { seq: 1, type: 'state', title: 'Состояние', text: 'станок встал', available_at: at('09:40:00') },
            { seq: 2, type: 'note', title: 'Мастер', text: 'ждём сырьё', available_at: at('09:45:12') },
          ],
        }),
      ),
    )
    expect(await screen.findByRole('heading', { name: 'Эмулятор TPA-01' })).toBeInTheDocument()
    expect(
      screen.getByText('Воспроизведение смены S01 в источник «Эмулятор · прогон 1» · запустил manager'),
    ).toBeInTheDocument()
    expect(screen.getByText('10:00:00')).toBeInTheDocument()
    expect(screen.getByLabelText('Прогресс 25%')).toBeInTheDocument()
    expect(screen.getByText('событий 120 из 480')).toBeInTheDocument()
    expect(screen.getByText('циклов 240 · состояний 6 · сообщений 3 · записей мастера 1')).toBeInTheDocument()
    expect(screen.getByText('ждём сырьё')).toBeInTheDocument()
    expect(screen.getByText('09:45:12')).toBeInTheDocument()

    // смена идёт: брак и OEE ещё неизвестны — показаны доступность и производительность «на сейчас»
    expect(await screen.findByText('Доступность на сейчас')).toBeInTheDocument()
    expect(screen.getByText('87,5%')).toBeInTheDocument()
    expect(screen.getByText('работа 105 мин из 120 мин')).toBeInTheDocument()
    expect(screen.getByText('90,0%')).toBeInTheDocument()
    expect(screen.getByText('брак станет известен в конце смены')).toBeInTheDocument()
    expect(screen.queryByText('OEE')).not.toBeInTheDocument()
    // плитка состояния станка (слово «Остановка» есть и в легенде графика состояний)
    const stateTile = screen.getByText('Состояние станка').parentElement!
    expect(stateTile).toHaveTextContent('Состояние станкаОстановкас 09:40:00')
    expect(screen.getByText('480')).toBeInTheDocument()
    expect(screen.getByText('последний цикл №240 · 30 с')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Открыть обзор смены/ })).toHaveAttribute(
      'href',
      '/shifts/shift-r1?source=emu-run-1',
    )
  })

  it('опрос идёт, пока прогон running, и останавливается после completed', async () => {
    const running = makeRun()
    const later = makeRun({ virtual_now: at('12:30:00'), progress: 0.56 })
    const done = makeRun({ status: 'completed', virtual_now: at('16:00:00'), progress: 1 })
    const { runGets, analysisGets } = renderRun(
      sequence(reply(running), reply(running), reply(later), reply(later), reply(later), reply(later), reply(done)),
    )
    await screen.findByText('10:00:00')
    expect(screen.getByText('Идёт')).toBeInTheDocument()

    // каждые 0,8 с перечитываются и прогон, и анализ воспроизводимой смены
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    expect(await screen.findByText('12:30:00')).toBeInTheDocument()
    expect(analysisGets()).toBeGreaterThanOrEqual(2)

    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(await screen.findByText('Смена завершена')).toBeInTheDocument()
    const runsAtStop = runGets()
    const analysisAtStop = analysisGets()
    // фейковое время прыгает на 4 с сразу, а React рисует на настоящих макрозадачах, поэтому один лишний
    // опрос после ответа «completed» возможен; правило — что после остановки запросов больше нет
    expect(runsAtStop).toBeGreaterThanOrEqual(7)
    await vi.advanceTimersByTimeAsync(POLL_MS * 10)
    expect(runGets()).toBe(runsAtStop)
    expect(analysisGets()).toBe(analysisAtStop)
  })

  it('пока прогон идёт, опрос не прекращается', async () => {
    const { runGets } = renderRun(reply(makeRun()))
    await screen.findByText('10:00:00')
    await vi.advanceTimersByTimeAsync(POLL_MS * 4)
    await waitFor(() => expect(runGets()).toBeGreaterThanOrEqual(5))
  })

  it('прогон на паузе не опрашивается', async () => {
    const { runGets } = renderRun(reply(makeRun({ status: 'paused' })))
    expect(await screen.findByText('Пауза')).toBeInTheDocument()
    await vi.advanceTimersByTimeAsync(POLL_MS * 10)
    expect(runGets()).toBe(1)
  })

  it('«Пауза»: команда pause без скорости; ответ кладётся в экран, опрос останавливается, анализ перечитан', async () => {
    const { user, fetch, runGets, analysisGets, commands } = renderRun(reply(makeRun()))
    fetch.routes[`POST ${ORG}/runs/run-1/commands`] = reply(makeRun({ status: 'paused' }))
    await screen.findByText('10:00:00')
    const analysisBefore = analysisGets()
    await user.click(screen.getByRole('button', { name: 'Пауза' }))
    expect(await screen.findByRole('button', { name: 'Продолжить' })).toBeInTheDocument()
    expect(commands()).toEqual([{ action: 'pause' }])
    await waitFor(() => expect(analysisGets()).toBeGreaterThan(analysisBefore))

    const runsAtPause = runGets()
    await vi.advanceTimersByTimeAsync(POLL_MS * 5)
    expect(runGets()).toBe(runsAtPause)
  })

  it('«Продолжить»: команда resume, и опрос возобновляется', async () => {
    const { user, fetch, runGets, commands } = renderRun(reply(makeRun({ status: 'paused' })))
    fetch.routes[`POST ${ORG}/runs/run-1/commands`] = reply(makeRun())
    await user.click(await screen.findByRole('button', { name: 'Продолжить' }))
    expect(await screen.findByRole('button', { name: 'Пауза' })).toBeInTheDocument()
    expect(commands()).toEqual([{ action: 'resume' }])
    await vi.advanceTimersByTimeAsync(POLL_MS * 2)
    await waitFor(() => expect(runGets()).toBeGreaterThanOrEqual(2))
  })

  it('скорость и «До конца смены»: что уходит на сервер', async () => {
    const { user, fetch, commands } = renderRun(reply(makeRun({ status: 'paused' })))
    fetch.routes[`POST ${ORG}/runs/run-1/commands`] = (req) =>
      reply(makeRun({ status: 'paused', speed: (req.body as { speed?: number }).speed ?? 600 }))
    await user.click(await screen.findByRole('radio', { name: '×5000' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: '×5000' })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.getByRole('radio', { name: '×600' })).toHaveAttribute('aria-checked', 'false')
    await user.click(screen.getByRole('button', { name: 'До конца смены' }))
    await waitFor(() => expect(commands()).toHaveLength(2))
    expect(commands()).toEqual([{ action: 'speed', speed: 5000 }, { action: 'finish' }])
  })

  it('пока команда выполняется, кнопки управления заблокированы', async () => {
    let open!: () => void
    const pending = new Promise<MockReply>((resolve) => (open = () => resolve(reply(makeRun({ status: 'paused' })))))
    const { user, fetch, commands } = renderRun(reply(makeRun()))
    fetch.routes[`POST ${ORG}/runs/run-1/commands`] = () => pending
    await user.click(await screen.findByRole('button', { name: 'Пауза' }))
    expect(screen.getByRole('button', { name: 'Пауза' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'До конца смены' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: '×60' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'До конца смены' }))
    open()
    expect(await screen.findByRole('button', { name: 'Продолжить' })).toBeEnabled()
    expect(commands()).toEqual([{ action: 'pause' }])
  })

  it('команда отклонена сервером — текст ошибки, состояние прогона не меняется', async () => {
    const { user, fetch } = renderRun(reply(makeRun({ status: 'paused' })))
    fetch.routes[`POST ${ORG}/runs/run-1/commands`] = errorReply(409, 'conflict', 'Прогон уже завершён.')
    await user.click(await screen.findByRole('button', { name: 'Продолжить' }))
    expect(await screen.findByText('Прогон уже завершён.')).toBeInTheDocument()
    expect(screen.getByText('Пауза')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Продолжить' })).toBeEnabled()
  })

  it('чужой прогон — управления нет, только наблюдение', async () => {
    renderRun(reply(makeRun({ can_control: false, owner: 'ivanov' })))
    expect(await screen.findByText('Управляет прогоном только тот, кто его запустил.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Пауза' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Скорость' })).not.toBeInTheDocument()
  })

  it('завершённая смена: итоговые OEE и годные, сверка совпадает, «Новый прогон» с тем же шаблоном и скоростью', async () => {
    const done = makeRun({
      status: 'completed',
      virtual_now: at('16:00:00'),
      progress: 1,
      speed: 5000,
      comparison: comparison(),
    })
    const { user, fetch } = renderRun(reply(done), { analysis: reply(makeAnalysis()) })
    fetch.routes[`POST ${ORG}/runs`] = reply(makeRun({ id: 'run-2' }), 201)

    expect(await screen.findByText('Смена закрыта')).toBeInTheDocument()
    expect(screen.getByText('76%')).toBeInTheDocument()
    expect(screen.getByText('88,9% × 90% × 95%')).toBeInTheDocument()
    expect(screen.getByText('1 368', { selector: 'b' })).toBeInTheDocument()
    expect(screen.getByText('брак 72 · недовыпуск 132')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Пауза' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Скорость' })).not.toBeInTheDocument()

    expect(screen.getByRole('heading', { name: /Итог прогона и исходная S01/ })).toHaveTextContent('совпадают')
    const goodRow = screen.getByRole('cell', { name: 'Годные, шт' }).closest('tr')!
    expect(cellsOf(goodRow)).toEqual(['Годные, шт', '1 368', '1 368'])

    await user.click(screen.getByRole('button', { name: 'Новый прогон с теми же условиями' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-2'))
    expect(fetch.callsTo('POST', `${ORG}/runs`)[0].body).toEqual({ template_shift_id: 'shift-s01', speed: 5000 })
  })

  it('указывает запись STOP и исходный интервал, если остановка потерялась в прогоне', async () => {
    const done = makeRun({
      status: 'completed',
      comparison: {
        ...comparison(),
        identical: false,
        stop_events: { replay: 1, template: 2 },
        first_stop_difference: {
          record_id: 'S01-D0',
          replay: null,
          template: { start: at('09:40:00'), end: at('10:10:00') },
        },
      },
    })
    renderRun(reply(done), { analysis: reply(makeAnalysis()) })
    const row = await screen.findByRole('row', { name: /Остановка S01-D0/ })
    expect(row).toHaveTextContent('Нет записи')
    expect(row).toHaveTextContent('09:40:00–10:10:00')
    expect(screen.getByText('есть расхождения')).toBeInTheDocument()
  })

  it('сверка с расхождением помечена, неизвестное значение — «—», а не 0', async () => {
    const done = makeRun({
      status: 'completed',
      comparison: comparison({ rejected: { replay: null, template: 72 }, good: { replay: 1300, template: 1368 } }),
    })
    renderRun(reply(done), { analysis: reply(makeAnalysis()) })
    expect(await screen.findByText('есть расхождения')).toBeInTheDocument()
    const rejectedRow = screen.getByRole('cell', { name: 'Брак, шт' }).closest('tr')!
    expect(cellsOf(rejectedRow)).toEqual(['Брак, шт', '—', '72'])
  })

  it('новый прогон не запустился — текст ошибки, остаёмся на старом', async () => {
    const { user, fetch } = renderRun(reply(makeRun({ status: 'completed' })), { analysis: reply(makeAnalysis()) })
    fetch.routes[`POST ${ORG}/runs`] = { networkError: true }
    await user.click(await screen.findByRole('button', { name: 'Новый прогон с теми же условиями' }))
    expect(await screen.findByText('Нет связи с сервером.')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-1')
  })

  it('упавший прогон: ошибка сервера видна, управления нет, статус «Ошибка», а не «завершена»', async () => {
    renderRun(reply(makeRun({ status: 'failed', error: 'Не удалось продолжить симуляцию: источник закрыт.' })))
    expect(await screen.findByText('Не удалось продолжить симуляцию: источник закрыт.')).toBeInTheDocument()
    expect(screen.getByText('Ошибка')).toBeInTheDocument()
    expect(screen.queryByText('Смена завершена')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Продолжить' })).not.toBeInTheDocument()
  })

  it('до первых событий анализа нет — «Ожидание первых событий…», показателей нет', async () => {
    renderRun(reply(makeRun({ replay_shift_id: null, status: 'paused' })))
    expect(await screen.findByText('Ожидание первых событий…')).toBeInTheDocument()
    expect(screen.queryByText('Состояние станка')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Открыть обзор смены/ })).not.toBeInTheDocument()
  })

  it('закрытые остановки ведут в «События» этой смены', async () => {
    const a = makeAnalysis({
      events: [
        {
          id: 'ev-1',
          record_id: 'st-2',
          shift_id: 'shift-r1',
          shift: 'S01',
          machine: 'TPA-01',
          start: at('09:40:00'),
          end: at('10:10:00'),
          duration_seconds: 1800,
          review_status: 'pending',
          assessment: null,
          decision: null,
        },
      ],
    })
    renderRun(reply(makeRun({ status: 'paused' })), { analysis: reply(a) })
    expect(await screen.findByText(/Остановок закрыто: 1/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'разобрать в «Событиях»' })).toHaveAttribute(
      'href',
      '/events?source=emu-run-1&shift=shift-r1&status=all',
    )
  })

  it('прогон не найден или чужой — общий текст 404, без подробностей', async () => {
    renderRun(errorReply(404, 'not_found', 'Прогон не найден.'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
  })
})
