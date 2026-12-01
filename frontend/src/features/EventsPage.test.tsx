/**
 * Экран 03 «События и остановка» целиком, через маршруты `App`: очередь, разбор остановки,
 * анализ ИИ и решение мастера. Сервер подменён моком `fetch`, поэтому проверяется и то, что уходит
 * в API (версия, ключ идемпотентности, параметры адреса), и то, что видит мастер.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Decision, EventDetail, EventRow } from '../shared/types'
import { at, makeAnalysis, makeMetrics } from '../test/fixtures'
import {
  controllerMessage,
  makeAssessment,
  makeDecision,
  makeEventDetail,
  makeEventRow,
  makeProposal,
  makeRawRecord,
  makeShiftSummary,
  masterNote,
  runningAssessment,
} from '../test/data/events'
import { renderApp } from '../test/render-app'
import {
  errorReply,
  makeCaps,
  reply,
  sequence,
  type MockReply,
  type MockRoutes,
  type RecordedRequest,
} from '../test/test-utils'

const ORG = '/api/v1/organizations/demo'
const EVENT = `${ORG}/events/S01-D0`
const ROUTE = '/events/S01-D0?source=training-01&shift=shift-s01'
/** Мастер участка: подтверждает причины. Сами кнопки решения берутся из `permissions` события. */
const MASTER = makeCaps(['production.read', 'decisions.confirm'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Вторая остановка смены — чтобы было куда перейти «Следующей на проверке». */
const secondRow = makeEventRow({ id: 'S01-D1', record_id: 'st-5', start: at('11:00:00'), end: at('11:20:00') })

function pageRoutes(detail: EventDetail = makeEventDetail(), queue: EventRow[] = [makeEventRow()]): MockRoutes {
  return {
    [`GET ${ORG}/events/${detail.id}`]: reply(detail),
    [`GET ${ORG}/events`]: reply({ data: queue }),
    [`GET ${ORG}/shifts/shift-s01/analysis`]: reply(makeAnalysis()),
  }
}

/**
 * Маленький «сервер» решения мастера: PUT сохраняет новую ревизию и поднимает версию события,
 * GET отдаёт текущее состояние. Так тест видит ту же последовательность, что и настоящий интерфейс.
 */
function decisionServer(initial: Partial<EventDetail> = {}) {
  const st = {
    version: 3,
    history: [] as Decision[],
    put: [] as RecordedRequest[],
    countedSeconds: 1800,
    invariants: { stop_seconds: 3000, oee: 0.76 as number | null },
    /** ответы на очередные PUT; когда кончатся — успешное сохранение */
    failures: [] as MockReply[],
  }
  const detail = () => {
    const current = st.history.at(-1) ?? null
    return makeEventDetail({
      assessment: makeAssessment(),
      ...initial,
      version: st.version,
      decision: current,
      decision_history: st.history,
      review_status: current ? 'confirmed' : 'pending',
    })
  }
  const routes: MockRoutes = {
    ...pageRoutes(),
    [`GET ${EVENT}`]: () => reply(detail()),
    [`GET ${ORG}/events`]: () => reply({ data: [makeEventRow({ review_status: detail().review_status }), secondRow] }),
    [`PUT ${EVENT}/decision`]: (req) => {
      st.put.push(req)
      const failure = st.failures.shift()
      if (failure) return failure
      const body = req.body as { category: string; comment: string | null }
      const titles: Record<string, string> = { failure: 'Поломка', changeover: 'Переналадка', other: 'Иное' }
      const from = st.history.at(-1)?.category ?? 'pending'
      st.history = [
        ...st.history,
        makeDecision({
          id: `dec-${st.history.length + 1}`,
          revision: st.history.length + 1,
          category: body.category,
          category_title: titles[body.category],
          comment: body.comment,
        }),
      ]
      st.version++
      return reply({
        decision: st.history.at(-1),
        applied_revision: st.history.length,
        allocation: { from_category: from, to_category: body.category, seconds: st.countedSeconds },
        invariants: st.invariants,
      })
    },
  }
  return { st, routes }
}

/** Рендер экрана и ожидание всех трёх загрузок: разбора, очереди и шапки смены. */
async function openEvents(routes: MockRoutes, { route = ROUTE, caps = MASTER } = {}) {
  const r = renderApp(route, { caps, routes })
  await screen.findByRole('heading', { level: 2, name: /^Остановка/ })
  await screen.findByText('OEE')
  await waitFor(() => expect(queue().querySelector('li, p, [role="alert"]')).not.toBeNull())
  return r
}

const queue = () => screen.getByRole('region', { name: 'Очередь остановок' })
const decisionBlock = () => screen.getByRole('heading', { name: 'Решение мастера' }).closest('.decision') as HTMLElement
const evidenceList = () => screen.getByRole('heading', { name: 'Доказательства' }).nextElementSibling as HTMLElement
const location = () => screen.getByTestId('location').textContent

describe('EventsPage: шапка и разбор остановки', () => {
  it('показывает смену, интервал, статус, длительность и простой/OEE смены', async () => {
    await openEvents(pageRoutes())
    expect(screen.getByRole('heading', { level: 1, name: 'Разбор остановок · смена S01 · TPA-01' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Остановка 09:40–10:10' })).toBeInTheDocument()
    // подпись — задача экрана и сколько ещё на проверке
    expect(screen.getByText(/Подтвердите причину каждой остановки/)).toHaveTextContent(
      'сверьте сообщение станка с записью мастера · Учебный набор',
    )
    const meta = screen.getByText('Длительность').parentElement!
    expect(meta).toHaveTextContent('На проверке')
    expect(meta).toHaveTextContent('30 мин')
    // простой смены 3000 с = 50 мин, OEE 0,76
    expect(screen.getByText('Простой').nextElementSibling).toHaveTextContent('50 мин')
    expect(screen.getByText('OEE').nextElementSibling).toHaveTextContent('76%')
  })

  it('крошка «Смена S01» ведёт на смену с тем же источником', async () => {
    await openEvents(pageRoutes())
    const back = screen.getAllByRole('link', { name: /Смена S01/ })[0]
    expect(back).toHaveAttribute('href', '/shifts/shift-s01?source=training-01')
  })

  it('показывает обе остановки на шкале всей смены и отмечает выбранную', async () => {
    const event = makeEventDetail()
    const tail = event.states.pop()!
    event.states.push(
      { ...tail, end: at('14:00:00') },
      { ...tail, record_id: 'st-4', state: 'STOP', start: at('14:00:00'), end: at('14:20:00') },
      { ...tail, record_id: 'st-5', start: at('14:20:00') },
    )
    await openEvents(pageRoutes(event))
    const bar = screen.getByRole('img', { name: 'Ход смены по состояниям' })
    expect(bar.querySelectorAll('.tick')[0]).toHaveTextContent('08:00')
    expect(Array.from(bar.querySelectorAll('.tick')).at(-1)).toHaveTextContent('16:00')
    expect(bar.querySelectorAll('.st-stop')).toHaveLength(2)
    expect(bar.querySelector('rect.hl title')).toHaveTextContent('Остановка 09:40–10:10')
    expect(bar.querySelector('path title')).toHaveTextContent('Выбранная остановка')
  })

  it('без ?shift= смена берётся из самого события — очередь грузится по нему', async () => {
    const { fetch } = await openEvents(pageRoutes(), { route: '/events/S01-D0?source=training-01' })
    const [q] = fetch.callsTo('GET', `${ORG}/events`)
    expect(q.search.get('shift')).toBe('shift-s01')
    expect(q.search.get('status')).toBe('pending')
  })

  it('404 — общий текст ErrorBox: не уточняем, существует ли событие в чужой области', async () => {
    renderApp('/events/S01-X?source=training-01&shift=shift-s01', {
      caps: MASTER,
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/events/S01-X`]: errorReply(404, 'not_found', 'Событие S01-X не найдено'),
      },
    })
    expect(await screen.findByText('Объект не найден или недоступен в вашей области.')).toBeInTheDocument()
    expect(screen.queryByText('Событие S01-X не найдено')).not.toBeInTheDocument()
    await screen.findByText('OEE')
  })
})

describe('EventsPage: доказательства и исходная запись', () => {
  it('сообщение станка и запись мастера — автор, время и текст', async () => {
    await openEvents(pageRoutes())
    const items = within(evidenceList()).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Станок · 09:40:07')
    expect(items[0]).toHaveTextContent('Зафиксировано падение давления в контуре')
    expect(items[1]).toHaveTextContent('Мастер · 09:41–10:10')
    expect(items[1]).toHaveTextContent('Устранили течь, после проверки запустились')
  })

  it('без свидетельств — пояснение вместо пустого списка', async () => {
    await openEvents(pageRoutes(makeEventDetail({ evidence: [] })))
    expect(screen.getByText('Нет сообщений станка и записей мастера, связанных с этой остановкой.')).toBeInTheDocument()
  })

  it('«Открыть в источнике» показывает исходную строку CSV и закрывается', async () => {
    const user = userEvent.setup()
    const { fetch } = await openEvents({
      ...pageRoutes(),
      [`GET ${ORG}/sources/training-01/records`]: { ...reply({ data: [makeRawRecord()] }), delay: 200 },
    })
    await user.click(within(evidenceList()).getAllByRole('button', { name: /Открыть в источнике/ })[0])

    const dialog = screen.getByRole('dialog', { name: 'Исходная запись' })
    expect(dialog).toHaveTextContent('Исходная запись ctl-101')
    expect(dialog).toHaveTextContent('Загрузка…')
    expect(await within(dialog).findByText(/Файл controller_messages\.csv, строка 42/)).toBeInTheDocument()
    // пакет импорта — первые 8 символов id
    expect(dialog).toHaveTextContent('пакет импорта 5f0c2a9e')
    expect(within(dialog).getByText('message', { selector: 'th' }).nextElementSibling).toHaveTextContent(
      'PRESSURE_DROP',
    )

    const [req] = fetch.callsTo('GET', `${ORG}/sources/training-01/records`)
    expect(Object.fromEntries(req.search)).toEqual({
      schema: 'controller_messages',
      record_id: 'ctl-101',
      machine: 'TPA-01',
      shift: 'S01',
    })

    await user.click(within(dialog).getByRole('button', { name: 'Закрыть' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('потоковое сообщение без CSV-пакета показывает номер, время записи на сервере и исходное время станка', async () => {
    const user = userEvent.setup()
    const row = {
      ...makeRawRecord(),
      filename: 'stream',
      batch_id: null,
      seq: 17,
      available_at: '2026-11-01T04:41:00Z',
      ingested_at: '2026-12-01T04:45:11Z',
      payload: { time: '2026-11-01T09:40:07+05:00', message: 'PRESSURE_DROP' },
    }
    await openEvents({ ...pageRoutes(), [`GET ${ORG}/sources/training-01/records`]: reply({ data: [row] }) })
    await user.click(within(evidenceList()).getAllByRole('button', { name: /Открыть в источнике/ })[0])
    const dialog = screen.getByRole('dialog', { name: 'Исходная запись' })
    expect(await within(dialog).findByText(/Потоковая запись № 17/)).toBeInTheDocument()
    expect(dialog).toHaveTextContent(/Принято сервером.*09:45/)
    expect(dialog).toHaveTextContent(/Доступно с.*09:41/)
    expect(dialog).toHaveTextContent('2026-11-01T09:40:07+05:00')
  })

  it('ошибка загрузки исходной записи — текст сервера в окне', async () => {
    const user = userEvent.setup()
    await openEvents({
      ...pageRoutes(),
      [`GET ${ORG}/sources/training-01/records`]: errorReply(403, 'forbidden', 'Нет права читать исходные данные.'),
    })
    await user.click(within(evidenceList()).getAllByRole('button', { name: /Открыть в источнике/ })[1])
    const dialog = screen.getByRole('dialog', { name: 'Исходная запись' })
    expect(await within(dialog).findByText('Нет права читать исходные данные.')).toBeInTheDocument()
    expect(dialog).toHaveTextContent('Исходная запись note-7')
  })

  it('запись не нашлась (пустой ответ) — окно говорит об этом, а не грузится бесконечно', async () => {
    const user = userEvent.setup()
    await openEvents({ ...pageRoutes(), [`GET ${ORG}/sources/training-01/records`]: reply({ data: [] }) })
    await user.click(within(evidenceList()).getAllByRole('button', { name: /Открыть в источнике/ })[0])
    const dialog = screen.getByRole('dialog', { name: 'Исходная запись' })
    expect(await within(dialog).findByText('Исходная запись не найдена.')).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent('Загрузка…')
  })

  it('медленный ответ на прежний клик не подменяет запись, открытую последней', async () => {
    const user = userEvent.setup()
    // ответ про ctl-101 отпускаем вручную — уже после того, как окно показало note-7
    let releaseFirst = () => {}
    const { fetch } = await openEvents({
      ...pageRoutes(),
      [`GET ${ORG}/sources/training-01/records`]: (req) =>
        req.search.get('record_id') === 'ctl-101'
          ? new Promise<MockReply>((resolve) => {
              releaseFirst = () => resolve(reply({ data: [makeRawRecord()] }))
            })
          : reply({ data: [makeRawRecord({ schema: 'master_notes', filename: 'master_notes.csv', row: 7 })] }),
    })
    const [first, second] = within(evidenceList()).getAllByRole('button', { name: /Открыть в источнике/ })
    await user.click(first)
    await user.click(second)
    const dialog = screen.getByRole('dialog', { name: 'Исходная запись' })
    expect(await within(dialog).findByText(/master_notes\.csv/)).toBeInTheDocument()

    releaseFirst()
    await waitFor(() => expect(fetch.fn.mock.settledResults.every((r) => r.type !== 'incomplete')).toBe(true))
    // ответ получен и разобран — дать ему шанс (ошибочно) обновить окно
    await new Promise((r) => setTimeout(r, 50))
    expect(dialog).toHaveTextContent('Исходная запись note-7')
    expect(dialog).not.toHaveTextContent('controller_messages.csv')
  })

  it('без права raw_read кнопки «Открыть в источнике» нет', async () => {
    const detail = makeEventDetail({ permissions: { propose: true, decide: true, ask_ai: true, raw_read: false } })
    await openEvents(pageRoutes(detail))
    expect(screen.queryByRole('button', { name: /Открыть в источнике/ })).not.toBeInTheDocument()
  })

  it('у наблюдения, добавленного в системе, исходной строки нет — и кнопки тоже', async () => {
    const detail = makeEventDetail({
      evidence: [controllerMessage(), masterNote({ origin: 'user', author: 'Технолог Ким', record_id: 'n-1' })],
    })
    await openEvents(pageRoutes(detail))
    const [machine, note] = within(evidenceList()).getAllByRole('listitem')
    expect(within(machine).getByRole('button', { name: /Открыть в источнике/ })).toBeInTheDocument()
    expect(note).toHaveTextContent('Технолог Ким · 09:41–10:10')
    expect(within(note).queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('EventsPage: анализ ИИ', () => {
  it('до анализа — что получит модель и кнопка запроса', async () => {
    await openEvents(pageRoutes())
    expect(screen.getByText('Анализ ИИ ещё не выполнялся')).toBeInTheDocument()
    expect(screen.getByText('Модель получит ctl-101 и note-7 и предложит категорию.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Запросить анализ ИИ' })).toBeEnabled()
  })

  it('без права ask_ai кнопки запроса нет, но разбор доступен', async () => {
    await openEvents(
      pageRoutes(makeEventDetail({ permissions: { propose: true, decide: true, ask_ai: false, raw_read: true } })),
    )
    expect(screen.getByText('Анализ ИИ ещё не выполнялся')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /анализ/i })).not.toBeInTheDocument()
  })

  it('running без SSE → запасной опрос раз в 1,5 с → предложение; опрос останавливается, очередь и шапка обновляются', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const done = makeEventDetail({ assessment: makeAssessment() })
    const { fetch } = await openEvents({
      ...pageRoutes(),
      [`GET ${EVENT}`]: sequence(
        reply(makeEventDetail()),
        reply(makeEventDetail({ assessment: runningAssessment() })),
        reply(makeEventDetail({ assessment: runningAssessment() })),
        reply(done),
      ),
      [`POST ${EVENT}/assessments`]: reply(runningAssessment(), 202),
    })
    const detailGets = () => fetch.callsTo('GET', EVENT).length
    const queueGets = () => fetch.callsTo('GET', `${ORG}/events`).length

    await user.click(screen.getByRole('button', { name: 'Запросить анализ ИИ' }))
    expect(await screen.findByText('Анализ выполняется…', { selector: '.ai-title' })).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${EVENT}/assessments`)).toHaveLength(1)
    // пока анализ идёт, кнопки повторного запуска нет — двойной запуск невозможен
    expect(screen.queryByRole('button', { name: /анализ/i })).not.toBeInTheDocument()
    const queueBefore = queueGets()

    await vi.advanceTimersByTimeAsync(1500)
    await waitFor(() => expect(detailGets()).toBe(3))
    expect(screen.getByText('Анализ выполняется…', { selector: '.ai-title' })).toBeInTheDocument()

    await vi.advanceTimersByTimeAsync(1500)
    expect(await screen.findByText('Предложение ИИ: Поломка')).toBeInTheDocument()
    // окончание анализа обновляет очередь: в ней тоже видна предложенная категория
    await waitFor(() => expect(queueGets()).toBe(queueBefore + 1))
    // предложение пришло после монтирования — и всё равно предвыбрано в решении мастера
    expect(within(decisionBlock()).getByRole('radio', { name: 'Поломка' })).toBeChecked()

    const after = detailGets()
    await vi.advanceTimersByTimeAsync(6000)
    expect(detailGets()).toBe(after)
  })

  it('ошибка запуска анализа — текст сервера, кнопка снова доступна', async () => {
    const user = userEvent.setup()
    await openEvents({
      ...pageRoutes(),
      [`POST ${EVENT}/assessments`]: errorReply(503, 'ai_unavailable', 'Модель сейчас недоступна.'),
    })
    await user.click(screen.getByRole('button', { name: 'Запросить анализ ИИ' }))
    expect(await screen.findByText('Модель сейчас недоступна.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Запросить анализ ИИ' })).toBeEnabled()
  })

  it('пока запуск отправляется, кнопка заблокирована и подписана «Запуск…»', async () => {
    const user = userEvent.setup()
    await openEvents({
      ...pageRoutes(),
      [`POST ${EVENT}/assessments`]: { ...errorReply(503, 'ai_unavailable', 'Нет'), delay: 300 },
    })
    await user.click(screen.getByRole('button', { name: 'Запросить анализ ИИ' }))
    expect(screen.getByRole('button', { name: 'Запуск…' })).toBeDisabled()
    await screen.findByText('Нет')
  })

  it('ошибка модели не блокирует ручное решение: «Повторить анализ» и форма мастера доступны', async () => {
    const failed = makeAssessment({
      status: 'error',
      category: null,
      category_title: null,
      error: { code: 'model_timeout', message: 'Модель не ответила за 30 с.' },
    })
    await openEvents(pageRoutes(makeEventDetail({ assessment: failed })))
    expect(screen.getByText('Не удалось выполнить анализ')).toBeInTheDocument()
    expect(screen.getByText('Модель не ответила за 30 с.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Повторить анализ' })).toBeInTheDocument()
    const block = decisionBlock()
    expect(within(block).getByRole('radiogroup', { name: 'Категория причины' })).toBeInTheDocument()
    // при ошибке предлагать нечего — ничего не предвыбрано
    expect(within(block).queryByRole('radio', { checked: true })).not.toBeInTheDocument()
  })

  it('готовое предложение — объяснение, на что опирается, модель и пометка об устаревших свидетельствах', async () => {
    await openEvents(pageRoutes(makeEventDetail({ assessment: makeAssessment({ stale: true }) })))
    expect(screen.getByText('Предложение ИИ: Поломка')).toBeInTheDocument()
    expect(screen.getByText(/Падение давления в контуре и устранённая течь/)).toBeInTheDocument()
    const meta = screen.getByText(/Опирается на/)
    expect(meta).toHaveTextContent('Опирается на ctl-101, note-7 · gpt-demo-2026-10 · stop-cause-v3')
    expect(meta).toHaveTextContent('свидетельства изменились после анализа')
  })

  it('противоречие — «Нужно уточнить» с вероятной категорией, она предвыбрана', async () => {
    const as = makeAssessment({ status: 'needs_clarification', evidence_ids: [], served_model: null })
    await openEvents(pageRoutes(makeEventDetail({ assessment: as })))
    expect(screen.getByText('Нужно уточнить · вероятно Поломка')).toBeInTheDocument()
    // без ссылок и без served_model — прочерк и имя запрошенной модели
    expect(screen.getByText(/Опирается на/)).toHaveTextContent('Опирается на — · gpt-demo ·')
    expect(within(decisionBlock()).getByRole('radio', { name: 'Поломка' })).toBeChecked()
  })
})

describe('EventsPage: решение мастера', () => {
  it('предложение ИИ предвыбрано: «Подтвердить» шлёт его с expected_version и Idempotency-Key', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    const { fetch } = await openEvents(server.routes)
    const block = decisionBlock()
    expect(block).toHaveTextContent('Причина остановки (вердикт не сохранён)')
    expect(within(block).getByRole('radio', { name: 'Поломка' })).toBeChecked()
    await user.type(within(block).getByRole('textbox', { name: /Что произошло/ }), 'Устранили течь в контуре')

    await user.click(within(block).getByRole('button', { name: 'Подтвердить' }))

    expect(await screen.findByText('Решение сохранено')).toHaveAttribute('role', 'status')
    const [put] = server.st.put
    expect(put.body).toEqual({ category: 'failure', comment: 'Устранили течь в контуре', expected_version: 3 })
    expect(put.headers['idempotency-key']).toMatch(UUID)
    await waitFor(() => expect(decisionBlock()).toHaveTextContent('Поломка · Мастер Иванов'))
    expect(decisionBlock()).toHaveTextContent('версия 1')
    // после сохранения перечитываются разбор, очередь и шапка
    expect(fetch.callsTo('GET', EVENT)).toHaveLength(2)
    // статус в шапке разбора (в очереди тот же статус — плашкой строки)
    await screen.findByText('Подтверждено', { selector: '.detail-head *' })
  })

  it('после сохранения — «Следующая на проверке» ведёт к следующей остановке с тем же источником и сменой', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    await openEvents({ ...server.routes, [`GET ${ORG}/events/S01-D1`]: reply(makeEventDetail({ ...secondRow })) })
    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))

    const next = await within(decisionBlock()).findByRole('button', { name: 'Следующая на проверке' })
    expect(within(decisionBlock()).getByRole('link', { name: 'К обзору смены' })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
    await user.click(next)
    expect(location()).toBe('/events/S01-D1?source=training-01&shift=shift-s01&status=pending')
    expect(await screen.findByRole('heading', { level: 2, name: 'Остановка 11:00–11:20' })).toBeInTheDocument()
    await waitFor(() => expect(within(queue()).getByRole('link', { name: /11:00–11:20/ })).toHaveClass('active'))
  })

  it('«Изменить причину» переводит фокус в выбор; другая категория — «Сохранить решение» и комментарий', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    await openEvents(server.routes)
    const block = decisionBlock()

    await user.click(within(block).getByRole('button', { name: 'Изменить причину' }))
    expect(within(block).getByRole('radio', { name: 'Переналадка' })).toHaveFocus()

    await user.click(within(block).getByRole('radio', { name: 'Переналадка' }))
    expect(within(block).queryByRole('button', { name: 'Подтвердить' })).not.toBeInTheDocument()
    await user.type(within(block).getByRole('textbox', { name: /Что произошло/ }), 'Меняли форму по плану')
    await user.click(within(block).getByRole('button', { name: 'Сохранить решение' }))

    await screen.findByText('Решение сохранено')
    const receipt = within(block).getByRole('region', { name: 'Результат сохранения' })
    expect(receipt).toHaveFocus()
    expect(receipt).toHaveTextContent('На проверке → Переналадка')
    expect(receipt).toHaveTextContent('ИИ предлагал «Поломка». Мастер выбрал «Переналадка».')
    expect(receipt).toHaveTextContent('30 мин')
    expect(receipt).toHaveTextContent('Общий простой50 мин')
    expect(receipt).toHaveTextContent('OEE76%')
    expect(server.st.put[0].body).toEqual({
      category: 'changeover',
      comment: 'Меняли форму по плану',
      expected_version: 3,
    })
    await waitFor(() => expect(decisionBlock()).toHaveTextContent('— «Меняли форму по плану»'))
  })

  it('при повторном выборе категории показывает учтённые минуты без перерыва и неизвестный OEE', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.countedSeconds = 1200
    server.st.invariants = { stop_seconds: 2400, oee: null }
    await openEvents(server.routes)
    const block = within(decisionBlock())
    await user.click(block.getByRole('button', { name: 'Подтвердить' }))
    await user.click(await block.findByRole('button', { name: 'Изменить решение' }))
    await user.click(block.getByRole('button', { name: 'Сохранить решение' }))
    const receipt = await block.findByRole('region', { name: 'Результат сохранения' })
    expect(receipt).toHaveTextContent('20 мин · Остаются в категории «Поломка»')
    expect(receipt).toHaveTextContent('Общий простой40 мин')
    expect(receipt).toHaveTextContent('OEE— · нет расчёта')
  })

  it('локальная модель связывает гипотезу со свидетельствами и оставляет выбор мастеру', async () => {
    const server = decisionServer({
      assessment: null,
      local_cause_hint: {
        status: 'proposed',
        method: 'naive_bayes_v1',
        category: 'failure',
        evidence_ids: ['ctl-101', 'note-7'],
      },
    })
    await openEvents(server.routes)
    const hint = screen.getByRole('region', { name: 'Локальная гипотеза причины' })
    expect(hint).toHaveTextContent('Байесовский классификатор предложил категорию «Поломка»')
    expect(hint).toHaveTextContent('ctl-101, note-7')
    expect(within(decisionBlock()).getByRole('radio', { name: 'Поломка' })).not.toBeChecked()
    expect(within(decisionBlock()).getByRole('button', { name: 'Сохранить решение' })).toBeDisabled()
  })

  it('при нехватке свидетельств локальная модель не показывает категорию', async () => {
    await openEvents(
      pageRoutes(
        makeEventDetail({
          local_cause_hint: {
            status: 'insufficient_evidence',
            method: 'naive_bayes_v1',
            category: null,
            evidence_ids: [],
          },
        }),
      ),
    )
    const hint = screen.getByRole('region', { name: 'Локальная гипотеза причины' })
    expect(hint).toHaveTextContent('Данных для локальной гипотезы недостаточно.')
    expect(hint).not.toHaveTextContent('предложил категорию')
  })

  it('без предложения ИИ ничего не выбрано и «Сохранить решение» недоступно до выбора', async () => {
    const user = userEvent.setup()
    const server = decisionServer({ assessment: null })
    await openEvents(server.routes)
    const block = decisionBlock()
    const save = within(block).getByRole('button', { name: 'Сохранить решение' })
    expect(save).toBeDisabled()
    await user.click(within(block).getByRole('radio', { name: 'Иное' }))
    expect(save).toBeEnabled()
    // При ручном выборе тоже можно записать результат осмотра.
    expect(within(block).getByRole('textbox', { name: /Что произошло/ })).toBeInTheDocument()
  })

  it('повтор после сетевой ошибки — тот же Idempotency-Key; следующее сохранение после успеха — новый', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.failures.push({ networkError: true })
    await openEvents(server.routes)

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    expect(await within(decisionBlock()).findByRole('alert')).toHaveTextContent('Нет связи с сервером.')
    // при сетевой ошибке не предлагаем «Обновить данные» — это не конфликт версий
    expect(within(decisionBlock()).queryByRole('button', { name: 'Обновить данные' })).not.toBeInTheDocument()

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    await screen.findByText('Решение сохранено')
    const [failed, retried] = server.st.put
    expect(retried.headers['idempotency-key']).toBe(failed.headers['idempotency-key'])

    await user.click(await within(decisionBlock()).findByRole('button', { name: 'Изменить решение' }))
    await user.click(within(decisionBlock()).getByRole('radio', { name: 'Переналадка' }))
    await user.click(within(decisionBlock()).getByRole('button', { name: 'Сохранить решение' }))
    await waitFor(() => expect(server.st.put).toHaveLength(3))
    const third = server.st.put[2]
    expect(third.headers['idempotency-key']).toMatch(UUID)
    expect(third.headers['idempotency-key']).not.toBe(failed.headers['idempotency-key'])
    // второе решение опирается на версию, поднятую первым
    expect(third.body).toMatchObject({ category: 'changeover', expected_version: 4 })
    await waitFor(() => expect(decisionBlock()).toHaveTextContent('версия 2'))
  })

  it('после сетевой ошибки мастер сменил причину — ключ новый: сервер связывает ключ с содержимым', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.failures.push({ networkError: true })
    await openEvents(server.routes)

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    await within(decisionBlock()).findByRole('alert')
    await user.click(within(decisionBlock()).getByRole('radio', { name: 'Переналадка' }))
    await user.type(within(decisionBlock()).getByRole('textbox'), 'Меняли форму')
    await user.click(within(decisionBlock()).getByRole('button', { name: /Сохранить/ }))
    await waitFor(() => expect(server.st.put).toHaveLength(2))
    const [failed, changed] = server.st.put
    expect(changed.body).toMatchObject({ category: 'changeover', comment: 'Меняли форму' })
    expect(changed.headers['idempotency-key']).toMatch(UUID)
    expect(changed.headers['idempotency-key']).not.toBe(failed.headers['idempotency-key'])
  })

  it('409 idempotency_conflict — понятный текст и «Обновить данные», следующая отправка с новым ключом', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.failures.push(errorReply(409, 'idempotency_conflict', 'С этим ключом уже принято другое решение.'))
    await openEvents(server.routes)

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    expect(await within(decisionBlock()).findByRole('alert')).toHaveTextContent(
      'Первая отправка этого решения уже дошла до сервера',
    )
    expect(within(decisionBlock()).getByRole('button', { name: 'Обновить данные' })).toBeInTheDocument()
    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    await waitFor(() => expect(server.st.put).toHaveLength(2))
    expect(server.st.put[1].headers['idempotency-key']).not.toBe(server.st.put[0].headers['idempotency-key'])
  })

  it('409 — сообщение о конфликте, «Обновить данные» перечитывает событие; новая попытка — с новой версией и ключом', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.failures.push(errorReply(409, 'version_conflict', 'Событие изменилось. Обновите данные.'))
    const { fetch } = await openEvents(server.routes)

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    const alert = await within(decisionBlock()).findByRole('alert')
    expect(alert).toHaveTextContent('Событие изменилось. Обновите данные.')

    // пока мастер думал, событие изменили: версия выросла
    server.st.version = 7
    const before = fetch.callsTo('GET', EVENT).length
    await user.click(within(alert).getByRole('button', { name: 'Обновить данные' }))
    await waitFor(() => expect(fetch.callsTo('GET', EVENT)).toHaveLength(before + 1))

    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    await screen.findByText('Решение сохранено')
    const [conflicted, again] = server.st.put
    expect(conflicted.body).toMatchObject({ expected_version: 3 })
    expect(again.body).toMatchObject({ expected_version: 7 })
    expect(again.headers['idempotency-key']).not.toBe(conflicted.headers['idempotency-key'])
    await waitFor(() => expect(decisionBlock()).toHaveTextContent('Поломка · Мастер Иванов'))
  })

  it('пока решение сохраняется, кнопка заблокирована и подписана «Сохранение…»', async () => {
    const user = userEvent.setup()
    const server = decisionServer()
    server.st.failures.push({ ...errorReply(500, 'error', 'Сбой'), delay: 300 })
    await openEvents(server.routes)
    await user.click(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' }))
    expect(within(decisionBlock()).getByRole('button', { name: 'Сохранение…' })).toBeDisabled()
    expect(await within(decisionBlock()).findByRole('alert')).toHaveTextContent('Сбой')
  })

  it('сохранённое решение: «Изменить решение» открывает форму с текущей версией, «Отмена» возвращает', async () => {
    const user = userEvent.setup()
    const decision = makeDecision({ comment: 'Течь в контуре' })
    await openEvents(
      pageRoutes(
        makeEventDetail({
          decision,
          decision_history: [decision],
          review_status: 'confirmed',
          assessment: makeAssessment(),
        }),
      ),
    )
    const block = decisionBlock()
    expect(block).toHaveTextContent('Поломка · Мастер Иванов')
    expect(block).toHaveTextContent('— «Течь в контуре»')
    // сразу после открытия — не «только что сохранено»
    expect(within(block).queryByText('Решение сохранено')).not.toBeInTheDocument()
    // очередь из одного события — переходить некуда
    expect(within(block).queryByRole('button', { name: 'Следующая на проверке' })).not.toBeInTheDocument()

    await user.click(within(block).getByRole('button', { name: 'Изменить решение' }))
    expect(block).toHaveTextContent('Причина остановки (сохранена версия 1: Поломка)')
    expect(within(block).getByRole('radio', { name: 'Поломка' })).toBeChecked()
    expect(within(block).getByRole('textbox', { name: /Что произошло/ })).toHaveValue('Течь в контуре')
    expect(within(block).getByRole('button', { name: 'Сохранить решение' })).toBeInTheDocument()

    await user.click(within(block).getByRole('button', { name: 'Отмена' }))
    expect(within(block).queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(within(block).getByRole('button', { name: 'Изменить решение' })).toBeInTheDocument()
  })

  it('без права decide форма решения не показывается — только пояснение', async () => {
    await openEvents(
      pageRoutes(
        makeEventDetail({
          assessment: makeAssessment(),
          permissions: { propose: false, decide: false, ask_ai: false, raw_read: false },
        }),
      ),
      {
        caps: makeCaps(['production.read']),
      },
    )
    const block = decisionBlock()
    expect(block).toHaveTextContent('Решение не сохранено. Подтверждать причину может мастер этого участка.')
    expect(within(block).queryByRole('radiogroup')).not.toBeInTheDocument()
    expect(within(block).queryByRole('button')).not.toBeInTheDocument()
    // предложение ИИ при этом видно: смотреть можно, подтверждать — нет
    expect(screen.getByText('Предложение ИИ: Поломка')).toBeInTheDocument()
  })

  it('без права decide сохранённое решение видно только для чтения', async () => {
    const decision = makeDecision({ comment: 'Течь в контуре' })
    await openEvents(
      pageRoutes(
        makeEventDetail({
          decision,
          review_status: 'confirmed',
          permissions: { propose: false, decide: false, ask_ai: false, raw_read: false },
        }),
      ),
      { caps: makeCaps(['production.read']) },
    )
    const block = decisionBlock()
    expect(block).toHaveTextContent('Поломка · Мастер Иванов')
    expect(block).toHaveTextContent('— «Течь в контуре»')
    expect(within(block).queryByRole('button', { name: 'Изменить решение' })).not.toBeInTheDocument()
  })
})

describe('EventsPage: история решений', () => {
  it('каждая ревизия и оценки ИИ — в раскрывающейся истории', async () => {
    const user = userEvent.setup()
    const v1 = makeDecision()
    const v2 = makeDecision({
      id: 'dec-2',
      revision: 2,
      category: 'changeover',
      category_title: 'Переналадка',
      comment: 'Уточнили по журналу',
      author: 'Мастер Сидоров',
      created_at: at('11:05:00'),
    })
    const failed = makeAssessment({ id: 'as-0', status: 'error', error: { code: 'model_timeout', message: 'x' } })
    await openEvents(
      pageRoutes(
        makeEventDetail({
          decision: v2,
          decision_history: [v1, v2],
          assessment: makeAssessment(),
          assessment_history: [failed, makeAssessment()],
          review_status: 'confirmed',
        }),
      ),
    )
    const summary = screen.getByText('История решений (2)')
    const history = summary.closest('details')!
    expect(history).not.toHaveAttribute('open')
    await user.click(summary)
    expect(history).toHaveAttribute('open')

    const [decisions, assessments] = within(history).getAllByRole('list')
    const revs = within(decisions).getAllByRole('listitem')
    expect(revs[0]).toHaveTextContent('v1: Поломка — Мастер Иванов')
    expect(revs[1]).toHaveTextContent('v2: Переналадка — Мастер Сидоров')
    expect(revs[1]).toHaveTextContent('— «Уточнили по журналу»')
    const asRows = within(assessments).getAllByRole('listitem')
    expect(asRows[0]).toHaveTextContent('ошибка: model_timeout · gpt-demo-2026-10')
    expect(asRows[1]).toHaveTextContent('предложение: Поломка')
    // код статуса не теряется — он в подсказке
    expect(within(asRows[1]).getByTitle('proposed')).toHaveTextContent('предложение: Поломка')
  })

  it('без решений истории нет', async () => {
    await openEvents(pageRoutes())
    expect(screen.queryByText(/История решений/)).not.toBeInTheDocument()
  })

  it('решения есть, оценок ИИ нет — блок «Оценки ИИ» не показывается', async () => {
    const decision = makeDecision()
    await openEvents(pageRoutes(makeEventDetail({ decision, decision_history: [decision] })))
    const history = screen.getByText('История решений (1)').closest('details')!
    expect(within(history).queryByText('Оценки ИИ')).not.toBeInTheDocument()
  })
})

describe('EventsPage: очередь событий', () => {
  const rows = [
    makeEventRow({
      assessment: makeAssessment(),
      decision: makeDecision({ category_title: 'Переналадка' }),
      review_status: 'confirmed',
    }),
    makeEventRow({ ...secondRow, assessment: runningAssessment() }),
    makeEventRow({ id: 'S01-D2', start: at('13:00:00'), end: at('13:05:00'), duration_seconds: 300 }),
  ]

  it('строки — интервал, длительность, категория и кто решил; ссылки сохраняют источник, смену и фильтр', async () => {
    await openEvents(pageRoutes(makeEventDetail(), rows))
    const links = within(queue()).getAllByRole('link')
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/events/S01-D0?source=training-01&shift=shift-s01&status=pending',
      '/events/S01-D1?source=training-01&shift=shift-s01&status=pending',
      '/events/S01-D2?source=training-01&shift=shift-s01&status=pending',
    ])
    // решение мастера важнее предложения ИИ
    expect(links[0]).toHaveTextContent('09:40–10:10 · 30 мин · Переналадка')
    expect(links[0]).toHaveTextContent('Решение мастера · Мастер Иванов')
    expect(links[0]).toHaveClass('active')
    // статус словами плашкой и кромкой строки того же тона
    expect(within(links[0]).getByText('Подтверждено')).toHaveClass('review-pill', 'review-ok')
    expect(links[0]).toHaveClass('review-ok')
    expect(links[1]).toHaveTextContent('Анализ выполняется…')
    expect(links[1]).not.toHaveClass('active')
    expect(links[2]).toHaveTextContent('13:00–13:05 · 5 мин')
    expect(links[2]).toHaveTextContent('Анализ не выполнен')
  })

  it('фильтр по умолчанию — «На проверке»; смена фильтра меняет адрес и перезапрашивает очередь', async () => {
    const user = userEvent.setup()
    const { fetch } = await openEvents(pageRoutes(makeEventDetail(), rows))
    const chips = within(queue()).getByRole('group', { name: 'Фильтр статуса' })
    expect(within(chips).getByRole('button', { name: 'На проверке' })).toHaveAttribute('aria-pressed', 'true')
    expect(fetch.callsTo('GET', `${ORG}/events`)[0].search.get('status')).toBe('pending')

    await user.click(within(chips).getByRole('button', { name: 'Подтверждены' }))
    expect(location()).toBe('/events/S01-D0?source=training-01&shift=shift-s01&status=confirmed')
    expect(within(chips).getByRole('button', { name: 'Подтверждены' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(chips).getByRole('button', { name: 'На проверке' })).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(fetch.callsTo('GET', `${ORG}/events`).at(-1)!.search.get('status')).toBe('confirmed'))
    await waitFor(() =>
      expect(within(queue()).getAllByRole('link')[0]).toHaveAttribute(
        'href',
        '/events/S01-D0?source=training-01&shift=shift-s01&status=confirmed',
      ),
    )
  })

  it('фильтр из адреса сохраняется в запросе и ссылках', async () => {
    const { fetch } = await openEvents(pageRoutes(makeEventDetail(), rows), { route: `${ROUTE}&status=all` })
    expect(fetch.callsTo('GET', `${ORG}/events`)[0].search.get('status')).toBe('all')
    expect(within(queue()).getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(queue()).getAllByRole('link')[1]).toHaveAttribute(
      'href',
      '/events/S01-D1?source=training-01&shift=shift-s01&status=all',
    )
  })

  it('пустая очередь по фильтру — пояснение', async () => {
    await openEvents(pageRoutes(makeEventDetail(), []))
    expect(within(queue()).getByText('Нет событий с этим статусом.')).toBeInTheDocument()
  })

  it('ошибка очереди не ломает разбор события', async () => {
    await openEvents({ ...pageRoutes(), [`GET ${ORG}/events`]: errorReply(500, 'error', 'Очередь недоступна.') })
    expect(within(queue()).getByRole('alert')).toHaveTextContent('Очередь недоступна.')
    expect(screen.getByRole('heading', { level: 2, name: 'Остановка 09:40–10:10' })).toBeInTheDocument()
  })
})

describe('EventsIndex: /events без выбранного события', () => {
  const streamCaps = makeCaps(['production.read'], { sources: [{ slug: 'line', title: 'Линия', kind: 'stream' }] })

  it.each(['stream', 'import'])('%s: пустая очередь принимает первую остановку', async (kind) => {
    const streams = new Map<string, EventTarget>()
    vi.stubGlobal(
      'EventSource',
      class extends EventTarget {
        constructor(url: string) {
          super()
          streams.set(url, this)
        }
        close() {}
      },
    )
    let newShift = false
    const old = makeShiftSummary({ id: 'shift-old', pending_events: 0 })
    renderApp('/events?source=line', {
      caps: makeCaps(['production.read'], { sources: [{ slug: 'line', title: 'Линия', kind }] }),
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/shifts`]: () => reply({ data: newShift ? [old, makeShiftSummary({ pending_events: 1 })] : [old] }),
        [`GET ${ORG}/events`]: (req) =>
          reply({ data: req.search.get('shift') === 'shift-s01' ? [makeEventRow()] : [] }),
      },
    })
    await screen.findByRole('heading', { name: 'Событий нет' })
    const streamUrl = `${ORG}/stream?queue_source=line`
    await waitFor(() => expect([...streams.keys()]).toContain(streamUrl))
    newShift = true
    await act(async () => {
      streams.get(streamUrl)!.dispatchEvent(new Event('proposals.changed'))
    })
    await screen.findByRole('heading', { level: 2, name: 'Остановка 09:40–10:10' })
    expect(location()).toBe('/events/S01-D0?source=line&shift=shift-s01&status=pending')
  })

  it('после отзыва доступа пустая очередь прекращает запасной опрос', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { fetch } = renderApp('/events?source=line&shift=shift-s01', {
      caps: streamCaps,
      routes: {
        [`GET ${ORG}/events`]: sequence(
          reply({ data: [] }),
          reply({ data: [] }),
          errorReply(403, 'forbidden', 'Доступ отозван.'),
        ),
      },
    })
    await screen.findByRole('heading', { name: 'Событий нет' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Недостаточно прав для этого раздела.')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20000)
    })
    expect(fetch.callsTo('GET', `${ORG}/events`)).toHaveLength(3)
  })

  it('без ?shift= берёт первую смену с остановками на проверке и открывает первое событие', async () => {
    const { fetch } = renderApp('/events?source=training-01', {
      caps: MASTER,
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/shifts`]: reply({
          data: [makeShiftSummary({ id: 'shift-s00', pending_events: 0 }), makeShiftSummary({ pending_events: 2 })],
        }),
      },
    })
    await waitFor(() => expect(location()).toBe('/events/S01-D0?source=training-01&shift=shift-s01&status=pending'))
    expect(fetch.callsTo('GET', `${ORG}/shifts`)[0].search.get('source')).toBe('training-01')
    await screen.findByRole('heading', { level: 2, name: 'Остановка 09:40–10:10' })
    await screen.findByText('OEE')
  })

  it('нет смен с остановками на проверке — первая смена источника', async () => {
    const { fetch } = renderApp('/events', {
      caps: MASTER,
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/shifts`]: reply({ data: [makeShiftSummary(), makeShiftSummary({ id: 'shift-s02' })] }),
      },
    })
    await waitFor(() => expect(location()).toMatch(/^\/events\/S01-D0\?/))
    // источник по умолчанию — первый из разрешений
    expect(fetch.callsTo('GET', `${ORG}/events`)[0].search.get('shift')).toBe('shift-s01')
    expect(location()).toBe('/events/S01-D0?source=training-01&shift=shift-s01&status=pending')
    await screen.findByText('OEE')
  })

  it('по фильтру пусто — открывает первое событие смены с любым статусом, фильтр в адресе остаётся', async () => {
    const { fetch } = renderApp('/events?source=training-01&shift=shift-s01&status=needs_clarification', {
      caps: MASTER,
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/events`]: (req) =>
          reply({ data: req.search.get('status') === 'all' ? [makeEventRow({ review_status: 'confirmed' })] : [] }),
      },
    })
    await waitFor(() => expect(location()).toMatch(/^\/events\/S01-D0/))
    // сначала по фильтру, затем запасной запрос без фильтра; дальше очередь уже грузит сама страница
    expect(
      fetch
        .callsTo('GET', `${ORG}/events`)
        .slice(0, 2)
        .map((c) => c.search.get('status')),
    ).toEqual(['needs_clarification', 'all'])
    expect(location()).toBe('/events/S01-D0?source=training-01&shift=shift-s01&status=needs_clarification')
    expect(await screen.findByText('Нет событий с этим статусом.')).toBeInTheDocument()
    await screen.findByText('OEE')
  })

  it('в смене нет остановок — «Событий нет»', async () => {
    renderApp('/events?shift=shift-s01', { caps: MASTER, routes: { [`GET ${ORG}/events`]: reply({ data: [] }) } })
    expect(await screen.findByRole('heading', { name: 'Событий нет' })).toBeInTheDocument()
    expect(screen.getByText(/В выбранной смене нет остановок/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть список смен' })).toHaveAttribute(
      'href',
      '/shifts?source=training-01',
    )
  })

  it('у источника нет смен — «Событий нет», без запроса очереди', async () => {
    const { fetch } = renderApp('/events', { caps: MASTER, routes: { [`GET ${ORG}/shifts`]: reply({ data: [] }) } })
    expect(await screen.findByRole('heading', { name: 'Событий нет' })).toBeInTheDocument()
    expect(fetch.callsTo('GET', `${ORG}/events`)).toHaveLength(0)
  })

  it('ошибка загрузки — ErrorBox', async () => {
    renderApp('/events?shift=shift-s01', {
      caps: MASTER,
      routes: { [`GET ${ORG}/events`]: errorReply(500, 'error', 'База недоступна.') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('База недоступна.')
  })

  it('мастер после входа попадает в очередь на проверке', async () => {
    renderApp('/', {
      // стартовый экран выбирается по роли (app/landing.ts): у мастера — очередь на проверке
      caps: { ...MASTER, roles: ['master'] },
      routes: { ...pageRoutes(), [`GET ${ORG}/shifts`]: reply({ data: [makeShiftSummary()] }) },
    })
    await waitFor(() => expect(location()).toBe('/events/S01-D0?source=training-01&shift=shift-s01&status=pending'))
    await screen.findByText('OEE')
  })
})

describe('EventsPage: шапка без данных смены', () => {
  it('пока анализ смены не загружен или недоступен, KPI не показываются, разбор работает', async () => {
    renderApp(ROUTE, {
      caps: MASTER,
      routes: {
        ...pageRoutes(),
        [`GET ${ORG}/shifts/shift-s01/analysis`]: errorReply(500, 'error', 'нет'),
      },
    })
    await screen.findByRole('heading', { level: 2, name: 'Остановка 09:40–10:10' })
    await within(queue()).findAllByRole('link')
    expect(screen.queryByText('OEE')).not.toBeInTheDocument()
  })

  it('метрики смены берутся из анализа', async () => {
    await openEvents({
      ...pageRoutes(),
      [`GET ${ORG}/shifts/shift-s01/analysis`]: reply(
        makeAnalysis({ metrics: makeMetrics({ stop_seconds: 600, oee: 0.5 }) }),
      ),
    })
    expect(screen.getByText('Простой').nextElementSibling).toHaveTextContent('10 мин')
    expect(screen.getByText('OEE').nextElementSibling).toHaveTextContent('50%')
  })
})

describe('EventsPage: предложения сотрудников', () => {
  it('блок стоит между анализом ИИ и решением мастера; отправка перечитывает разбор, очередь и шапку', async () => {
    const user = userEvent.setup()
    let proposals = [makeProposal()]
    const routes: MockRoutes = {
      ...pageRoutes(),
      [`GET ${EVENT}`]: () => reply(makeEventDetail({ assessment: makeAssessment(), proposals })),
      [`POST ${EVENT}/proposals`]: () => {
        const saved = makeProposal({ id: 'prop-2', category: 'other', comment: null, evidence: [] })
        proposals = [...proposals, saved]
        return reply(saved, 201)
      },
    }
    const { fetch } = await openEvents(routes)

    const heading = screen.getByRole('heading', { name: 'Предложения сотрудников (1)' })
    const ai = screen.getByText('Предложение ИИ: Поломка')
    const decision = screen.getByRole('heading', { name: 'Решение мастера' })
    expect(ai.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(heading.compareDocumentPosition(decision) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const block = screen.getByRole('region', { name: /Предложения сотрудников/ })
    await user.click(within(block).getByRole('button', { name: 'Предложить причину' }))
    const form = within(block).getByRole('form', { name: 'Предложить причину' })
    await user.click(within(form).getByRole('radio', { name: 'Иное' }))
    await user.click(within(form).getByRole('button', { name: 'Отправить предложение' }))

    expect(await screen.findByRole('heading', { name: 'Предложения сотрудников (2)' })).toBeInTheDocument()
    expect(fetch.callsTo('GET', EVENT).length).toBeGreaterThanOrEqual(2)
    expect(fetch.callsTo('GET', `${ORG}/events`).length).toBeGreaterThanOrEqual(2)
    // предложение не сохраняет решение: форма мастера по-прежнему ждёт подтверждения
    expect(fetch.callsTo('PUT', `${EVENT}/decision`)).toHaveLength(0)
    expect(within(decisionBlock()).getByRole('button', { name: 'Подтвердить' })).toBeInTheDocument()
  })
})
