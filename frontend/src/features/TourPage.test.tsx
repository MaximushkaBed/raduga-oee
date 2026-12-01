/**
 * Экран 15 «Учебный разбор S01». Главное: шаг засчитывает сервер — «Далее» на текущем шаге шлёт
 * `complete`, на пройденном просто переходит; будущий шаг по адресу не открыть; шаг решения
 * не засчитать без сохранённого решения, а засчитывается он с его версией; решение уходит
 * в личную копию тура с ключом идемпотентности; выход и «Пройти заново» идут через сервер.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { EventDetail } from '../shared/types'
import { makeDecision, makeEventDetail } from '../test/data/events'
import { makeEpisode } from '../test/fixtures'
import { renderApp } from '../test/render-app'
import { errorReply, gated, makeCaps, reply, sequence, type MockRoutes, type RecordedRequest } from '../test/test-utils'
import type { ForecastExample } from './tour/ForecastExampleStep'
import type { TourOverview, TourSession } from './tour/tour'

const ID = 'tour-1'
const API = `/api/v1/demo/sessions/${ID}`
const STEPS = ['Обзор', 'Источники', 'Решение мастера', 'Результат']

const session = (completed: number, overrides: Partial<TourSession> = {}): TourSession => ({
  id: ID,
  tour: 's01',
  dataset_version: 'basic-s01-v1',
  expires_at: '2026-12-01T09:00:00Z',
  source_id: 'src-1',
  shift_id: 'shift-s01',
  event_id: 'S01-D0',
  current_step: Math.min(completed + 1, 4),
  completed_steps: completed,
  steps: STEPS,
  completed: completed === 4,
  can_complete_step: completed !== 2,
  ...overrides,
})

const overview = (pending = 2): TourOverview => ({
  shift_id: 'shift-s01',
  machine: 'TPA-01',
  good: 1368,
  target_good: 1500,
  stop_seconds: 3000,
  oee: 0.76,
  incomplete_reasons: [],
  pending_events: pending,
  observed_good: null,
  no_signal_seconds: 0,
  signal_gap: null,
  coverage: 1,
})

/**
 * Сервер тура в памяти: прогресс, решение и засчитывание шагов по тем же правилам, что у бэкенда
 * (docs/architecture/demo-s01.md) — шаг 3 только с версией сохранённого решения.
 */
function tourServer(completed = 0) {
  const st = { completed, decision: null as EventDetail['decision'] }
  const view = () => session(st.completed, { can_complete_step: st.completed !== 2 || st.decision !== null })
  const event = () =>
    makeEventDetail({
      decision: st.decision,
      review_status: st.decision ? 'confirmed' : 'pending',
      permissions: { propose: false, raw_read: false, ask_ai: false, decide: st.completed === 2 },
    })
  const routes: MockRoutes = {
    [`GET ${API}`]: () => reply(view()),
    [`GET ${API}/workspace/shifts/shift-s01/analysis`]: () => reply(overview(st.decision ? 1 : 2)),
    [`GET ${API}/workspace/events/S01-D0`]: () => reply(event()),
    [`PUT ${API}/workspace/events/S01-D0/decision`]: (req: RecordedRequest) => {
      st.decision = makeDecision({ category: (req.body as { category: string }).category, author: 'Учебный мастер' })
      return reply({ decision: st.decision })
    },
  }
  for (const n of [1, 2, 3, 4])
    routes[`POST ${API}/steps/${n}/complete`] = (req: RecordedRequest) => {
      const revision = (req.body as { decision_revision?: number } | null)?.decision_revision
      if (n === 3 && revision !== st.decision?.revision)
        return errorReply(409, 'decision_required', 'Сохраните и проверьте текущую версию решения.')
      st.completed = n
      return reply(view())
    }
  return { st, routes }
}

const open = (step: number, routes: MockRoutes) =>
  renderApp(`/demo/sessions/${ID}/steps/${step}`, { caps: makeCaps(['production.read', 'demos.use']), routes })
const location = () => screen.getByTestId('location')
const side = () => screen.getByRole('complementary', { name: 'Подсказка шага' })

describe('TourPage: шаги', () => {
  it('шаг 1: показатели копии; «К источникам» засчитывает шаг на сервере и ведёт на шаг 2', async () => {
    const { routes } = tourServer(0)
    const { fetch } = open(1, routes)
    expect(await screen.findByRole('heading', { level: 1, name: 'Обзор смены S01' })).toBeInTheDocument()
    expect(screen.getByText('1 368')).toBeInTheDocument()
    expect(screen.getByText('76%')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Почему смена не выполнила план' })).not.toBeInTheDocument()
    expect(within(side()).getByText('Шаг 1 из 4')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'К источникам' }))
    await waitFor(() => expect(location()).toHaveTextContent(`/demo/sessions/${ID}/steps/2`))
    expect(fetch.callsTo('POST', `${API}/steps/1/complete`)).toHaveLength(1)
    expect(await screen.findByText('Зафиксировано падение давления в контуре')).toBeInTheDocument()
  })

  it('сопоставляет недовыпуск к заданию и потери к максимуму, показывает замедление отработанного цикла', async () => {
    const { routes } = tourServer()
    const analysis: TourOverview = {
      ...overview(),
      shortfall: 132,
      losses: { max_units: 1800, stops_units: 200, slowdown_units: 160, scrap_units: 72, total_units: 432 },
      slowdown_episodes: [makeEpisode({ avg_duration_s: 42 })],
      cycle_modes: {
        method: 'kmeans_1d_v1',
        status: 'available',
        sample_size: 720,
        fast: { mean_s: 30, count: 480 },
        slow: { mean_s: 40, count: 240 },
      },
    }
    routes[`GET ${API}/workspace/shifts/shift-s01/analysis`] = reply(analysis)
    open(1, routes)

    const section = await screen.findByRole('region', { name: 'Почему смена не выполнила план' })
    expect(section).toHaveTextContent('До задания не хватило 132 шт.')
    expect(section).toHaveTextContent('К максимуму 1 800 шт')
    expect(within(section).getByRole('img', { name: 'Остановки 200, замедления 160, брак 72 шт' })).toBeInTheDocument()
    expect(section).toHaveTextContent('432 шт')
    expect(section).toHaveTextContent('В состоянии RUN станок продолжал выпускать изделия')
    expect(section).toHaveTextContent('средний цикл занял 42 с при нормативе 30 с')
    const modes = screen.getByRole('region', { name: 'Режимы работы по длительности цикла' })
    expect(modes).toHaveTextContent('k-means разделила 720 циклов')
    expect(modes).toHaveTextContent('Быстрый режим30 с в среднем · 480 циклов')
    expect(modes).toHaveTextContent('Медленный режим40 с в среднем · 240 циклов')
  })

  it('будущий шаг по адресу не открывается — переход на текущий', async () => {
    open(4, tourServer(1).routes)
    await waitFor(() => expect(location()).toHaveTextContent(`/demo/sessions/${ID}/steps/2`))
    expect(await screen.findByRole('heading', { level: 1, name: 'Разбор события' })).toBeInTheDocument()
  })

  it('пройденный шаг: «Далее» только переходит, повторно на сервер не шлёт', async () => {
    const { fetch } = open(1, tourServer(2).routes)
    await userEvent.click(await screen.findByRole('button', { name: 'К источникам' }))
    await waitFor(() => expect(location()).toHaveTextContent(`/demo/sessions/${ID}/steps/2`))
    expect(fetch.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
  })

  it('шаг 3: без решения результат закрыт; решение — в копию тура; шаг засчитан с его версией', async () => {
    const { routes } = tourServer(2)
    const { fetch } = open(3, routes)
    const result = await screen.findByRole('button', { name: 'Показать результат' })
    expect(result).toBeDisabled()
    expect(within(side()).getByText('Сначала сохраните решение.')).toBeInTheDocument()
    await waitFor(() =>
      expect(side()).toHaveTextContent('После сохранения на проверке останется 1 остановка. Общий простой — 50 мин'),
    )

    await userEvent.click(screen.getByRole('radio', { name: 'Поломка' }))
    await userEvent.click(screen.getByRole('button', { name: 'Сохранить решение' }))
    await waitFor(() => expect(result).toBeEnabled())
    const [put] = fetch.callsTo('PUT', `${API}/workspace/events/S01-D0/decision`)
    expect(put.body).toEqual({ category: 'failure', comment: null, expected_version: 3 })
    expect(put.headers['idempotency-key']).toBeTruthy()
    expect(screen.getByText(/Учебный мастер/)).toBeInTheDocument()

    await userEvent.click(result)
    await waitFor(() => expect(location()).toHaveTextContent(`/demo/sessions/${ID}/steps/4`))
    expect(fetch.callsTo('POST', `${API}/steps/3/complete`)[0].body).toEqual({ decision_revision: 1 })
    expect(await screen.findByRole('heading', { level: 1, name: 'Результат' })).toBeInTheDocument()
  })

  it('шаг 3: прогресс уже разрешает завершить, а карточка ещё без решения — кнопка ждёт карточку', async () => {
    const { routes } = tourServer(2)
    // сервер видит решение (can_complete_step), но в прочитанной карточке D0 его ещё нет
    routes[`GET ${API}`] = reply(session(2, { can_complete_step: true }))
    open(3, routes)
    const result = await screen.findByRole('button', { name: 'Показать результат' })
    await screen.findByRole('radio', { name: 'Поломка' })
    expect(result).toBeDisabled()
    expect(within(side()).getByText('Сначала сохраните решение.')).toBeInTheDocument()
  })

  it('шаг 4: «Завершить» — демонстрация пройдена, «Пройти заново» заменяет копию', async () => {
    const { routes } = tourServer(3)
    routes['POST /api/v1/demo/sessions'] = reply(session(0, { id: 'tour-2' }), 201)
    const { fetch } = open(4, routes)
    await userEvent.click(await screen.findByRole('button', { name: 'Завершить демонстрацию' }))
    expect(await within(side()).findByRole('status')).toHaveTextContent('Демонстрация пройдена.')
    await userEvent.click(screen.getByRole('button', { name: 'Пройти заново' }))
    await waitFor(() => expect(location()).toHaveTextContent('/demo/sessions/tour-2/steps/1'))
    expect(fetch.callsTo('POST', '/api/v1/demo/sessions')[0].body).toEqual({
      tour: 's01',
      organization: 'demo',
      restart_from: ID,
    })
  })
})

describe('TourPage: выход и ошибки', () => {
  it('«Выйти из демо» — сервер решает, куда вернуть', async () => {
    const { routes } = tourServer(1)
    routes[`POST ${API}/exit`] = reply({ screen: 'help', organization: 'demo', shift_id: null })
    open(2, routes)
    await userEvent.click(await screen.findByRole('button', { name: 'Выйти из демо' }))
    await waitFor(() => expect(location()).toHaveTextContent(/^\/help$/))
  })

  it('отказ засчитать шаг — текст сервера в панели, шаг не меняется', async () => {
    const { routes } = tourServer(0)
    routes[`POST ${API}/steps/1/complete`] = errorReply(409, 'step_out_of_order', 'Сначала завершите текущий шаг.')
    open(1, routes)
    await userEvent.click(await screen.findByRole('button', { name: 'К источникам' }))
    expect(await within(side()).findByRole('alert')).toHaveTextContent('Сначала завершите текущий шаг.')
    expect(location()).toHaveTextContent(`/demo/sessions/${ID}/steps/1`)
  })

  it('истёкшая или чужая сессия — пустое состояние со ссылкой на справку', async () => {
    open(1, { [`GET ${API}`]: errorReply(404, 'not_found', 'Учебная сессия не найдена.') })
    expect(await screen.findByRole('heading', { name: 'Учебная сессия не найдена' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Начните демонстрацию заново' })).toHaveAttribute('href', '/help')
  })
})

describe('TourPage: подготовленный прогон на 21 день', () => {
  const url = `${API}/forecast-example`
  const forecastSession = (completed: number) =>
    session(completed, {
      tour: 'days21',
      shift_id: null,
      event_id: null,
      can_complete_step: true,
      steps: ['Условия', 'Ход смен', 'Прогноз', 'Проверка по факту'],
    })
  const conditions = { machine: 'ТПА-01', days: 21, seed: 42, target_good: 1500, description: 'Одна дневная смена.' }
  const history = [{ shift: 'D20', good: 1194, end: '2026-11-20T16:00:00+05:00' }]
  const forecast = {
    target_shift: 'D21',
    target_start: '2026-11-21T08:00:00+05:00',
    cutoff: '2026-11-20T16:00:00+05:00',
    predicted_good: 1158,
    range_low: 1006,
    range_high: 1309,
    model_version: 'test',
    input_shifts: ['D20'],
  }
  const evaluation = { actual_good: 1156, abs_error: 2, in_range: true, evaluated_at: '2026-11-21T16:00:00+05:00' }
  const stepMaterial = (step: number): ForecastExample => ({
    step,
    conditions,
    history: step >= 2 ? history : [],
    forecast: step >= 3 ? forecast : null,
    evaluation: step === 4 ? evaluation : null,
  })

  it('при возврате на шаг прогноза скрывает факт до ответа сервера и запрашивает снимок до целевой смены', async () => {
    const issued = gated(reply(stepMaterial(3)))
    const { fetch } = open(4, {
      [`GET ${API}`]: reply(forecastSession(3)),
      [`GET ${url}?step=4`]: reply(stepMaterial(4)),
      [`GET ${url}?step=3`]: issued.handler,
    })
    expect(await screen.findByText('Фактический выпуск')).toBeVisible()
    expect(screen.getByText('1 156 шт.')).toBeVisible()
    await userEvent.click(within(side()).getByRole('link', { name: 'Назад' }))
    expect(screen.queryByText('Фактический выпуск')).not.toBeInTheDocument()
    expect(within(side()).getByRole('button', { name: 'Открыть факт смены' })).toBeDisabled()
    issued.release()
    expect(await screen.findByRole('heading', { level: 1, name: 'Прогноз на смену D21' })).toBeVisible()
    expect(screen.getByText('1 158 шт.')).toBeVisible()
    expect(screen.queryByText('1 156 шт.')).not.toBeInTheDocument()
    expect(fetch.calls.map((c) => c.path).some((url) => url.includes('/workspace/'))).toBe(false)
  })

  it('при недоступном материале ограничивает переход и позволяет повторить загрузку', async () => {
    const { fetch } = open(1, {
      [`GET ${API}`]: reply(forecastSession(0)),
      [`GET ${url}?step=1`]: sequence(
        errorReply(503, 'demo_dataset_unavailable', 'Учебный пример временно недоступен.'),
        reply(stepMaterial(1)),
      ),
      [`GET ${url}?step=2`]: reply(stepMaterial(2)),
      [`POST ${API}/steps/1/complete`]: reply(forecastSession(1)),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Учебный пример временно недоступен.')
    expect(within(side()).getByRole('button', { name: 'Посмотреть ход смен' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Условия прогона' })).toBeVisible()
    await userEvent.click(within(side()).getByRole('button', { name: 'Посмотреть ход смен' }))
    expect(await screen.findByRole('table', { name: 'Завершённые смены подготовленного прогона' })).toHaveTextContent(
      'D20',
    )
    expect(fetch.callsTo('POST', `${API}/steps/1/complete`)).toHaveLength(1)
  })
})
