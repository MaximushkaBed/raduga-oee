/**
 * Экран 06 «Симуляция N дней» — `/scenarios/runs/:id` для прогона по сценарию: виртуальные часы, прогноз
 * на следующую смену (или почему его ещё нет), условия сценария, проверка прогнозов, управление прогоном.
 * Прогон обновляет `RunPage`; вид прогноза (`forecast-view`) перечитывается, только когда закрылась смена
 * или сменился статус, — это проверяется на фейковых таймерах.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { renderApp } from '../../test/render-app'
import { errorReply, makeCaps, reply, type MockHandler, type MockReply } from '../../test/test-utils'
import { at, makeForecastView, observation } from '../../test/fixtures'
import { forecastFor } from '../../test/data/forecast'
import { makeScenarioRun } from '../../test/data/scenarios'
import type { ForecastView, RunInfo, ScenarioInfo } from '../../shared/types'

const ORG = '/api/v1/organizations/demo'
const POLL_MS = 800
const caps = makeCaps(['production.read', 'scenarios.read', 'scenarios.create', 'runs.control_own'])

/** Прогон «день 14 из 21, пауза, 14 ноября 16:00» — пример экрана 06. */
const paused = (overrides: Partial<RunInfo> = {}, scenario: Partial<ScenarioInfo> = {}) =>
  makeScenarioRun({ status: 'paused', ...overrides }, scenario)

/** Наблюдения D01…Dn: полные смены с постепенным снижением годных. */
const observations = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const dd = String(i + 1).padStart(2, '0')
    return observation(`D${dd}`, `2026-11-${dd}`, 1450 - i * 8)
  })

/** Вид прогноза на конец дня 14: выпущен прогноз на D15. */
const viewDay14 = (overrides: Partial<ForecastView> = {}) => {
  const current = forecastFor(15)
  return makeForecastView({
    as_of: at('16:00:00', '2026-11-14'),
    observations: observations(14),
    forecasts: [forecastFor(14, { evaluation: null }), current],
    current,
    summary: { issued: 4, evaluated: 3, in_range: 2, deferred: 1, pending: 1, mean_abs_error: 30 },
    min_history: 3,
    factors: [
      { kind: 'cycle_up', text: 'Средний цикл растёт: 31 → 36 с за неделю' },
      { kind: 'incomplete', text: 'Смена D10 исключена: неполные данные' },
      { kind: 'raw_material', text: 'Задержки сырья по понедельникам' },
    ],
    ...overrides,
  })
}

function renderView(run: MockHandler, view: MockHandler = reply(viewDay14())) {
  const user = userEvent.setup()
  const r = renderApp('/scenarios/runs/run-s', {
    caps,
    routes: { [`GET ${ORG}/runs/run-s`]: run, [`GET ${ORG}/runs/run-s/forecast-view`]: view },
  })
  const commands = () => r.fetch.callsTo('POST', `${ORG}/runs/run-s/commands`).map((c) => c.body)
  return { user, commands, ...r }
}

describe('ScenarioRunView: прогноз и данные прогона', () => {
  it('шапка, часы, прогноз на следующую смену с заданием и диапазоном', async () => {
    renderView(reply(paused()))
    expect(await screen.findByRole('heading', { name: 'Симуляция 21 дн.', level: 1 })).toBeInTheDocument()
    expect(screen.getByText('Синтетический сценарий')).toBeInTheDocument()
    expect(screen.getByText('TPA-01 · Постепенное замедление · версия 2 · вариант 42')).toBeInTheDocument()
    expect(screen.getByText('День 14 из 21')).toBeInTheDocument()
    expect(screen.getByText('Пауза')).toBeInTheDocument()
    expect(screen.getByText('14 ноября 2026 г. · 16:00:00')).toBeInTheDocument()

    expect(await screen.findByRole('heading', { name: 'На смену D15 ожидается недовыпуск' })).toBeInTheDocument()
    // подпись плитки стоит прямо перед значением
    const kpi = (value: string) => screen.getByText(value).previousElementSibling
    expect(kpi('1 330 шт')).toHaveTextContent('Прогноз')
    expect(kpi('1 500 шт')).toHaveTextContent('Задание')
    expect(kpi('1 240–1 420 шт')).toHaveTextContent('Диапазон')
    expect(
      screen.getByText('Прогноз выпущен 14 нояб., 16:00 по 7 полным сменам · расчёт: тренд по последним сменам'),
    ).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Годные изделия по сменам: наблюдения и прогноз' })).toBeInTheDocument()
    expect(screen.getByLabelText('День 14 из 21')).toBeInTheDocument()
    expect(screen.getByText('закрыто смен: 13 · событий 9 000 из 15 000')).toBeInTheDocument()
  })

  it('прогноз не ниже задания — «ожидается выполнение задания»', async () => {
    const current = forecastFor(15, { predicted_good: 1500 })
    renderView(reply(paused()), reply(viewDay14({ current, forecasts: [current] })))
    expect(
      await screen.findByRole('heading', { name: 'На смену D15 ожидается выполнение задания' }),
    ).toBeInTheDocument()
  })

  it('мало истории — вместо числа сказано, сколько полных смен не хватает', async () => {
    renderView(
      reply(paused({}, { day_now: 2, days_done: 1 })),
      reply(
        makeForecastView({
          observations: observations(1),
          history_needed: 2,
          min_history: 3,
          current: null,
          forecasts: [],
        }),
      ),
    )
    expect(await screen.findByText(/сейчас не хватает 2/)).toHaveTextContent(
      'Нужно минимум 3 полных смены истории, сейчас не хватает 2. Прогноз не выдаётся по недостаточным данным.',
    )
    expect(screen.getByRole('heading', { name: 'Прогноз ещё не выпущен' })).toBeInTheDocument()
    expect(
      screen.getByText('Расчёт: тренд по последним полным сменам, прогноз — на одну смену вперёд'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/ожидается/)).not.toBeInTheDocument()
    expect(screen.getByText('Сравним с результатом, когда поступят новые данные.')).toBeInTheDocument()
    expect(screen.getByText('Пока мало наблюдений для выводов.')).toBeInTheDocument()
  })

  it('истории хватает, но прогноза нет — без счётчика «не хватает»', async () => {
    renderView(reply(paused()), reply(viewDay14({ current: null, history_needed: 0 })))
    expect(await screen.findByRole('heading', { name: 'Прогноз ещё не выпущен' })).toBeInTheDocument()
    expect(screen.queryByText(/не хватает/)).not.toBeInTheDocument()
  })

  it('боковая панель: параметры сценария, только включённые условия, описание, отметка ИИ', async () => {
    renderView(
      reply(
        paused(
          {},
          {
            spec: {
              ...makeScenarioRun().scenario!.spec,
              effects: {
                cycle_multiplier_end: 1,
                reject_rate: 0.05,
                raw_material_delays: true,
                signal_gaps: false,
                stop_profile: 'none',
              },
            },
          },
        ),
      ),
    )
    await screen.findByText('Сценарий', { selector: 'h2' })
    const kv = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling
    expect(kv('Длительность')).toHaveTextContent('21 дн.')
    expect(kv('Оборудование')).toHaveTextContent('TPA-01')
    expect(kv('График')).toHaveTextContent('1 смена в день, 08:00')
    expect(kv('Норматив')).toHaveTextContent('30 с × 2, задание 1 500')
    expect(screen.getByText('Перебои сырья')).toBeInTheDocument()
    expect(screen.getByText('Без фоновых остановок')).toBeInTheDocument()
    expect(screen.getByText('Брак 5%')).toBeInTheDocument()
    expect(screen.queryByText(/Замедление цикла/)).not.toBeInTheDocument()
    expect(screen.queryByText('Пропуски связи')).not.toBeInTheDocument()
    expect(screen.getByText('«Постепенное увеличение времени цикла.»')).toBeInTheDocument()
    expect(screen.getByText('Составлен с ИИ')).toBeInTheDocument()
  })

  it('«Что влияет на прогноз»: рост, исключённые неполные смены и прочее различаются значком', async () => {
    renderView(reply(paused()))
    await screen.findByText('Средний цикл растёт: 31 → 36 с за неделю')
    const factor = (text: string) => screen.getByText(text, { exact: false }).closest('li')!
    expect(factor('Средний цикл растёт')).toHaveTextContent('↗Средний цикл растёт: 31 → 36 с за неделю')
    expect(factor('Смена D10 исключена')).toHaveTextContent('⚠Смена D10 исключена: неполные данные')
    expect(factor('Задержки сырья по понедельникам')).toHaveTextContent('→Задержки сырья по понедельникам')
    expect(
      screen.getByText('Объяснение основано на поступивших данных, а не на заданных условиях сценария.'),
    ).toBeInTheDocument()
  })

  it('проверка прогнозов: счётчики, отложенные из-за неполных данных, ссылка на отчёт текущего прогноза', async () => {
    renderView(reply(paused()))
    expect(
      await screen.findByText('Проверено 3, в диапазоне 2, ожидают 1, отложено 1 (неполные данные).'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Отчёт прогона/ })).toHaveAttribute('href', '/forecasts/fc-15')
    expect(screen.getByRole('link', { name: /Открыть наблюдения/ })).toHaveAttribute('href', '/shifts?source=scn-run-s')
  })

  it('без отложенных проверок — без слов «отложено»', async () => {
    renderView(
      reply(paused()),
      reply(
        viewDay14({ summary: { issued: 2, evaluated: 1, in_range: 1, deferred: 0, pending: 1, mean_abs_error: 10 } }),
      ),
    )
    expect(await screen.findByText('Проверено 1, в диапазоне 1, ожидают 1.')).toBeInTheDocument()
  })

  it('наблюдений ещё нет — ссылки на них нет', async () => {
    renderView(
      reply(paused({}, { day_now: 1, days_done: 0 })),
      reply(makeForecastView({ history_needed: 3, min_history: 3 })),
    )
    await screen.findByRole('heading', { name: 'Прогноз ещё не выпущен' })
    expect(screen.queryByRole('link', { name: /Открыть наблюдения/ })).not.toBeInTheDocument()
  })

  // ТЗ: неизвестное не выдаётся за определённое — если вид прогноза не загрузился, мы не знаем, выпущен ли прогноз
  it('ошибка загрузки вида прогноза видна, а не выдаётся за «прогноз ещё не выпущен»; «Повторить» перечитывает', async () => {
    const { user, fetch } = renderView(reply(paused()), errorReply(500, 'error', 'Сервис прогноза недоступен.'))
    await screen.findByRole('heading', { name: 'Симуляция 21 дн.' })
    expect(await screen.findByText('Сервис прогноза недоступен.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Не удалось загрузить прогноз' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Прогноз ещё не выпущен' })).not.toBeInTheDocument()

    fetch.routes[`GET ${ORG}/runs/run-s/forecast-view`] = reply(makeForecastView({ history_needed: 3, min_history: 3 }))
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { name: 'Прогноз ещё не выпущен' })).toBeInTheDocument()
  })
})

describe('ScenarioRunView: завершение и чужой прогон', () => {
  it('сценарий завершён: новых прогнозов нет, отчёт — по последнему выпущенному, повтор с теми же seed и датой', async () => {
    const done = makeScenarioRun(
      { status: 'completed', progress: 1, virtual_now: at('16:00:00', '2026-11-21'), speed: 5000 },
      { day_now: 21, days_done: 21 },
    )
    const view = viewDay14({ current: null, forecasts: [forecastFor(20), forecastFor(21)] })
    const { user, fetch } = renderView(reply(done), reply(view))
    fetch.routes[`POST ${ORG}/scenarios/ver-1/runs`] = reply(makeScenarioRun({ id: 'run-t' }), 201)

    expect(await screen.findByRole('link', { name: /Отчёт прогона/ })).toHaveAttribute('href', '/forecasts/fc-21')
    expect(screen.getByRole('heading', { name: 'Сценарий завершён: новых прогнозов нет' })).toBeInTheDocument()
    expect(screen.getByText('Сценарий завершён', { selector: 'span' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Пауза|Продолжить/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Новый прогон с теми же условиями' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-t'))
    // тот же seed и дата начала — события повторятся один в один
    expect(fetch.callsTo('POST', `${ORG}/scenarios/ver-1/runs`)[0].body).toEqual({
      speed: 5000,
      seed: 42,
      start_date: '2026-11-01',
    })
  })

  it('повтор не запустился — текст ошибки', async () => {
    const { user, fetch } = renderView(reply(paused({ status: 'completed' })))
    fetch.routes[`POST ${ORG}/scenarios/ver-1/runs`] = errorReply(409, 'run_active', 'У вас уже идёт прогон.')
    await user.click(await screen.findByRole('button', { name: 'Новый прогон с теми же условиями' }))
    expect(await screen.findByText('У вас уже идёт прогон.')).toBeInTheDocument()
  })

  it('чужой прогон — отчёт без управления, с пояснением, кто управляет', async () => {
    renderView(reply(paused({ can_control: false, owner: 'ivanov' })))
    expect(
      await screen.findByText('Прогон запустил ivanov: управление доступно только ему, отчёт — в вашей области.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Продолжить|Следующая смена/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Скорость' })).not.toBeInTheDocument()
  })

  it('прогон упал — ошибка сервера видна, статус «Ошибка», управления нет', async () => {
    renderView(reply(paused({ status: 'failed', error: 'Не удалось продолжить симуляцию.' })))
    expect(await screen.findByText('Не удалось продолжить симуляцию.')).toBeInTheDocument()
    expect(screen.getByText('Ошибка')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Продолжить|Пауза/ })).not.toBeInTheDocument()
  })
})

describe('ScenarioRunView: управление прогоном', () => {
  it('на паузе: «Продолжить», «Следующая смена», скорость — что уходит на сервер', async () => {
    const { user, fetch, commands } = renderView(reply(paused()))
    fetch.routes[`POST ${ORG}/runs/run-s/commands`] = (req) => {
      const body = req.body as { action: string; speed?: number }
      return reply(paused({ speed: body.speed ?? 600 }))
    }
    await user.click(await screen.findByRole('button', { name: '▶ Продолжить' }))
    await waitFor(() => expect(commands()).toHaveLength(1))
    await user.click(screen.getByRole('button', { name: 'Следующая смена →' }))
    await waitFor(() => expect(commands()).toHaveLength(2))
    await user.click(screen.getByRole('radio', { name: '×5000' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: '×5000' })).toHaveAttribute('aria-checked', 'true'))
    expect(commands()).toEqual([{ action: 'resume' }, { action: 'next_shift' }, { action: 'speed', speed: 5000 }])
  })

  it('идёт: «Пауза» — команда pause, ответ сразу на экране', async () => {
    const { user, fetch, commands } = renderView(reply(makeScenarioRun()))
    fetch.routes[`POST ${ORG}/runs/run-s/commands`] = reply(paused())
    await user.click(await screen.findByRole('button', { name: '❚❚ Пауза' }))
    expect(await screen.findByRole('button', { name: '▶ Продолжить' })).toBeInTheDocument()
    expect(commands()).toEqual([{ action: 'pause' }])
  })

  it('пока команда выполняется — «Обработка…», кнопки заблокированы', async () => {
    let open!: () => void
    const pending = new Promise<MockReply>((resolve) => (open = () => resolve(reply(paused({}, { day_now: 15 })))))
    const { user, fetch, commands } = renderView(reply(paused()))
    fetch.routes[`POST ${ORG}/runs/run-s/commands`] = () => pending
    await user.click(await screen.findByRole('button', { name: 'Следующая смена →' }))
    expect(screen.getByRole('button', { name: 'Обработка…' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '▶ Продолжить' })).toBeDisabled()
    expect(screen.getByRole('radio', { name: '×1' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '▶ Продолжить' }))
    open()
    expect(await screen.findByText('День 15 из 21')).toBeInTheDocument()
    expect(commands()).toEqual([{ action: 'next_shift' }])
  })

  it('команда отклонена — текст сервера', async () => {
    const { user, fetch } = renderView(reply(paused()))
    fetch.routes[`POST ${ORG}/runs/run-s/commands`] = errorReply(409, 'conflict', 'Прогон уже завершён.')
    await user.click(await screen.findByRole('button', { name: 'Следующая смена →' }))
    expect(await screen.findByText('Прогон уже завершён.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Следующая смена →' })).toBeEnabled()
  })

  it.each([
    [600, at('16:00:00', '2026-11-14'), '≈ 17 мин до конца при ×600'],
    [5000, at('16:00:00', '2026-11-14'), '≈ 2 мин до конца при ×5000'],
    [1, at('16:00:00', '2026-11-14'), '≈ 168 ч до конца при ×1'],
    [600, at('14:20:00', '2026-11-21'), '≈ 10 с до конца при ×600'],
    [600, at('16:00:00', '2026-11-21'), '≈ 1 с до конца при ×600'],
  ])('оценка реального времени до конца: ×%i с %s → «%s»', async (speed, virtual_now, text) => {
    renderView(reply(paused({ speed, virtual_now })))
    expect(await screen.findByText(text)).toBeInTheDocument()
  })
})

describe('ScenarioRunView: обновление вида прогноза', () => {
  it('forecast-view перечитывается, когда закрылась смена, а не на каждом обновлении прогона', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let current = makeScenarioRun({}, { days_done: 13 })
    const { fetch } = renderView(() => reply(current))
    const runGets = () => fetch.callsTo('GET', `${ORG}/runs/run-s`).length
    const viewGets = () => fetch.callsTo('GET', `${ORG}/runs/run-s/forecast-view`).length
    await screen.findByRole('heading', { name: 'На смену D15 ожидается недовыпуск' })
    const initial = viewGets()

    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    await waitFor(() => expect(runGets()).toBeGreaterThanOrEqual(3))
    expect(viewGets()).toBe(initial)

    // смена D14 закрылась — выйдет новый прогноз, вид надо перечитать
    current = makeScenarioRun({}, { days_done: 14, day_now: 15 })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await waitFor(() => expect(viewGets()).toBe(initial + 1))
    await vi.advanceTimersByTimeAsync(POLL_MS * 3)
    expect(viewGets()).toBe(initial + 1)

    // смена статуса (прогон завершился) — тоже повод перечитать
    current = makeScenarioRun({ status: 'completed' }, { days_done: 14, day_now: 15 })
    await vi.advanceTimersByTimeAsync(POLL_MS)
    await waitFor(() => expect(viewGets()).toBe(initial + 2))
    expect(await screen.findByText('Сценарий завершён', { selector: 'span' })).toBeInTheDocument()
  })
})
