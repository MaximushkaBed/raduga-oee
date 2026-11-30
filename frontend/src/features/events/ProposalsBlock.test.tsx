/**
 * Блок «Предложения сотрудников» в разборе остановки (`EventDetailView`): список, форма, права,
 * ошибки сервера и повтор с тем же ключом. Карточку держит маленькая обёртка, которая после
 * отправки перечитывает её через `GET /events/{id}` — так же, как `EventsPage` после решения мастера.
 */
import { useCallback, useEffect, useState } from 'react'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { api, orgUrl } from '../../shared/api'
import type { EventDetail, Proposal } from '../../shared/types'
import { at } from '../../test/fixtures'
import {
  controllerMessage,
  makeAssessment,
  makeDecision,
  makeEventDetail,
  makeProposal,
  makeRawRecord,
  masterNote,
} from '../../test/data/events'
import {
  errorReply,
  gated,
  makeCaps,
  renderWithApp,
  reply,
  type MockReply,
  type MockRoutes,
  type RecordedRequest,
} from '../../test/test-utils'
import { EventDetailView } from './EventDetailView'

const ORG = '/api/v1/organizations/demo'
const EVENT = `${ORG}/events/S01-D0`
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** Карточка из «сервера»; `onChanged` перечитывает её, как `refreshAll` в `EventsPage`. */
function Card() {
  const [e, setE] = useState<EventDetail | null>(null)
  const load = useCallback(async () => setE(await api.get<EventDetail>(orgUrl('demo', '/events/S01-D0'))), [])
  useEffect(() => {
    void load()
  }, [load])
  if (!e) return <p>Загрузка карточки</p>
  return <EventDetailView event={e} org="demo" source="training-01" onChanged={load} queue={[]} onNext={() => {}} />
}

/**
 * Сервер предложений: POST сохраняет предложение со снимком текста свидетельств (201), повтор с тем же
 * ключом и тем же телом отдаёт сохранённое (200), GET карточки показывает накопленный список.
 */
function proposalServer(initial: Partial<EventDetail> = {}) {
  const st = {
    proposals: [...(initial.proposals ?? [])] as Proposal[],
    posts: [] as RecordedRequest[],
    /** ответы на очередные POST; когда кончатся — успешное сохранение */
    failures: [] as MockReply[],
    byKey: new Map<string, Proposal>(),
  }
  const detail = () => makeEventDetail({ ...initial, proposals: st.proposals })
  const routes: MockRoutes = {
    [`GET ${EVENT}`]: () => reply(detail()),
    [`POST ${EVENT}/proposals`]: (req) => {
      st.posts.push(req)
      const failure = st.failures.shift()
      if (failure) return failure
      const key = req.headers['idempotency-key']
      const previous = st.byKey.get(key)
      if (previous) return reply(previous, 200)
      const body = req.body as { category: string; comment: string | null; evidence: { record_id: string }[] }
      const texts = new Map(detail().evidence.map((r) => [r.record_id, r.text]))
      const saved = makeProposal({
        id: `prop-${st.proposals.length + 1}`,
        author: 'Дмитрий Соколов',
        category: body.category,
        comment: body.comment,
        evidence: (body.evidence as Proposal['evidence']).map((r) => ({ ...r, text: texts.get(r.record_id) ?? '' })),
        created_at: at('10:30:00'),
      })
      st.byKey.set(key, saved)
      st.proposals = [...st.proposals, saved]
      return reply(saved, 201)
    },
  }
  return { st, routes }
}

async function openCard(routes: MockRoutes) {
  const r = renderWithApp(<Card />, { caps: makeCaps(['production.read', 'decisions.propose']), routes })
  await screen.findByRole('heading', { level: 2, name: /^Остановка/ })
  return r
}

const block = () => screen.getByRole('region', { name: /Предложения сотрудников/ })
const form = () => screen.getByRole('form', { name: 'Предложить причину' })
const decisionBlock = () => screen.getByRole('heading', { name: 'Решение мастера' }).closest('.decision') as HTMLElement

describe('Предложения сотрудников: список', () => {
  it('показывает роль и отзыв собственного предложения, сохраняет возможность повторить после ошибки', async () => {
    const row = makeProposal({ author_roles: ['Оператор'], can_withdraw: true })
    const { st, routes } = proposalServer({ proposals: [row] })
    let attempts = 0
    routes[`POST ${EVENT}/proposals/${row.id}/withdraw`] = () => {
      if (++attempts === 1) return errorReply(503, 'unavailable', 'Повторите позже.')
      st.proposals = [{ ...row, withdrawn_at: at('11:00:00'), can_withdraw: false }]
      return reply(st.proposals[0])
    }
    await openCard(routes)
    expect(block()).toHaveTextContent('Дмитрий Соколов · Оператор')
    await userEvent.click(screen.getByRole('button', { name: 'Отозвать предложение' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Повторите позже.')
    await userEvent.click(screen.getByRole('button', { name: 'Отозвать предложение' }))
    expect(await screen.findByText('Отозвано автором')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Отозвать предложение' })).toBeNull()
  })

  it('автор, время, категория, комментарий и свидетельство со снимком текста', async () => {
    const proposal = makeProposal({
      evidence: [
        { kind: 'controller_message', record_id: 'ctl-101', text: 'Зафиксировано падение давления в контуре' },
        { kind: 'master_note', record_id: 'note-7', revision: 1, text: 'Устранили течь, после проверки запустились' },
      ],
    })
    await openCard(proposalServer({ proposals: [proposal] }).routes)

    expect(within(block()).getByRole('heading', { name: 'Предложения сотрудников (1)' })).toBeInTheDocument()
    expect(block()).toHaveTextContent('Окончательную причину сохраняет мастер.')
    const [item] = within(block())
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('proposal'))
    expect(item).toHaveTextContent('Дмитрий Соколов')
    expect(item).toHaveTextContent('10:12')
    expect(item).toHaveTextContent('Предлагает: Поломка')
    expect(item).toHaveTextContent('«Проверить давление в контуре.»')
    expect(item).toHaveTextContent('Ждёт решения мастера')
    expect(item).toHaveTextContent('Станок · Зафиксировано падение давления в контуре')
    expect(item).toHaveTextContent('Мастер · Устранили течь, после проверки запустились')
    expect(item).toHaveTextContent('note-7, версия 1')
  })

  it('«Открыть в источнике» у основания открывает ту же исходную строку, что и в доказательствах', async () => {
    const user = userEvent.setup()
    const { fetch } = await openCard({
      ...proposalServer({ proposals: [makeProposal()] }).routes,
      [`GET ${ORG}/sources/training-01/records`]: reply({ data: [makeRawRecord()] }),
    })
    await user.click(within(block()).getByRole('button', { name: /Открыть в источнике/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Исходная запись' })
    expect(await within(dialog).findByText(/Файл controller_messages\.csv, строка 42/)).toBeInTheDocument()
    const [req] = fetch.callsTo('GET', `${ORG}/sources/training-01/records`)
    expect(Object.fromEntries(req.search)).toMatchObject({ schema: 'controller_messages', record_id: 'ctl-101' })
  })

  it('без raw_read и у наблюдения, добавленного в системе, кнопки источника нет', async () => {
    const userNote = masterNote({ origin: 'user', author: 'Анна Ким', record_id: 'u-1' })
    const proposal = makeProposal({
      evidence: [{ kind: 'master_note', record_id: 'u-1', revision: 1, text: userNote.text }],
    })
    await openCard(proposalServer({ proposals: [proposal], evidence: [controllerMessage(), userNote] }).routes)
    expect(block()).toHaveTextContent('Анна Ким · Устранили течь')
    expect(within(block()).queryByRole('button', { name: /Открыть в источнике/ })).not.toBeInTheDocument()
  })

  it('заметку исправили после подачи — в предложении текст на момент подачи и пометка', async () => {
    const proposal = makeProposal({
      evidence: [{ kind: 'master_note', record_id: 'note-7', revision: 1, text: 'Течь в контуре' }],
    })
    await openCard(
      proposalServer({ proposals: [proposal], evidence: [masterNote({ revision: 2, text: 'Течь устранена' })] }).routes,
    )
    expect(block()).toHaveTextContent('Мастер · Течь в контуре')
    expect(block()).toHaveTextContent('заметку исправили после подачи')
  })

  it('соотношение с решением мастера: совпадает или другая причина', async () => {
    const proposals = [makeProposal(), makeProposal({ id: 'prop-2', category: 'changeover', comment: null })]
    await openCard(proposalServer({ proposals, decision: makeDecision({ category: 'failure' }) }).routes)
    const items = within(block())
      .getAllByRole('listitem')
      .filter((li) => li.classList.contains('proposal'))
    expect(items[0]).toHaveTextContent('Совпадает с решением мастера')
    expect(items[1]).toHaveTextContent('В решении мастера — другая причина')
    expect(items[1]).toHaveTextContent('Предлагает: Переналадка')
  })

  it('с правом и без предложений — пояснение и кнопка «Предложить причину»', async () => {
    await openCard(proposalServer().routes)
    expect(block()).toHaveTextContent('Сотрудники пока не предлагали причину этой остановки.')
    expect(within(block()).getByRole('button', { name: 'Предложить причину' })).toBeInTheDocument()
  })
})

describe('Предложения сотрудников: права', () => {
  const noPropose = { propose: false, decide: false, ask_ai: false, raw_read: true }

  it('без права propose и без предложений блока нет', async () => {
    await openCard(proposalServer({ permissions: noPropose }).routes)
    expect(screen.queryByRole('region', { name: /Предложения сотрудников/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Предложить причину' })).not.toBeInTheDocument()
  })

  it('без права propose предложения видны, а формы нет', async () => {
    await openCard(proposalServer({ permissions: noPropose, proposals: [makeProposal()] }).routes)
    expect(block()).toHaveTextContent('Дмитрий Соколов')
    expect(within(block()).queryByRole('button', { name: 'Предложить причину' })).not.toBeInTheDocument()
  })
})

describe('Предложения сотрудников: форма', () => {
  it('отправка — категория, комментарий, отмеченные свидетельства и ключ; карточка перечитывается', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    const { fetch } = await openCard(server.routes)

    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))
    const send = within(form()).getByRole('button', { name: 'Отправить предложение' })
    expect(send).toBeDisabled()
    await user.click(within(form()).getByRole('radio', { name: 'Переналадка' }))
    await user.type(within(form()).getByRole('textbox', { name: /Комментарий/ }), '  Меняли пресс-форму  ')
    await user.click(within(form()).getByRole('checkbox', { name: /Устранили течь/ }))
    await user.click(send)

    expect(await within(block()).findByRole('status')).toHaveTextContent(
      'Предложение отправлено. Решение остаётся за мастером.',
    )
    const [post] = server.st.posts
    expect(post.body).toEqual({
      category: 'changeover',
      comment: 'Меняли пресс-форму',
      evidence: [{ kind: 'master_note', record_id: 'note-7', revision: 1 }],
    })
    expect(post.headers['idempotency-key']).toMatch(UUID)
    // карточка перечитана тем же GET, новое предложение в списке, форма закрыта
    await waitFor(() => expect(fetch.callsTo('GET', EVENT)).toHaveLength(2))
    expect(await within(block()).findByText('Переналадка')).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: 'Предложить причину' })).not.toBeInTheDocument()
    // решение мастера не тронуто: ни PUT, ни сохранённого вердикта
    expect(fetch.callsTo('PUT', `${EVENT}/decision`)).toHaveLength(0)
    expect(within(decisionBlock()).queryByText('Решение сохранено')).not.toBeInTheDocument()
  })

  it('категория не предвыбрана предложением ИИ, а выбор формы не сбивает выбор мастера', async () => {
    const user = userEvent.setup()
    await openCard(proposalServer({ assessment: makeAssessment() }).routes)
    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))

    for (const r of within(form()).getAllByRole('radio')) expect(r).not.toBeChecked()
    expect(within(decisionBlock()).getByRole('radio', { name: 'Поломка' })).toBeChecked()
    await user.click(within(form()).getByRole('radio', { name: 'Иное' }))
    // у групп разные name: отметка в форме предложения не снимает предвыбор мастера
    expect(within(decisionBlock()).getByRole('radio', { name: 'Поломка' })).toBeChecked()
  })

  it('без свидетельств — без списка отметок, ссылок в запросе нет', async () => {
    const user = userEvent.setup()
    const server = proposalServer({ evidence: [] })
    await openCard(server.routes)
    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))
    expect(within(form()).queryByRole('checkbox')).not.toBeInTheDocument()
    await user.click(within(form()).getByRole('radio', { name: 'Иное' }))
    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
    await waitFor(() => expect(server.st.posts).toHaveLength(1))
    expect(server.st.posts[0].body).toEqual({ category: 'other', comment: null, evidence: [] })
  })

  it('«Отмена» закрывает форму без запроса', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    await openCard(server.routes)
    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))
    await user.click(within(form()).getByRole('button', { name: 'Отмена' }))
    expect(screen.queryByRole('form', { name: 'Предложить причину' })).not.toBeInTheDocument()
    expect(server.st.posts).toHaveLength(0)
  })

  it('пока предложение отправляется, кнопка заблокирована и подписана «Отправка…»', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    const gate = gated(reply(makeProposal(), 201))
    server.routes[`POST ${EVENT}/proposals`] = gate.handler
    await openCard(server.routes)
    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))
    await user.click(within(form()).getByRole('radio', { name: 'Поломка' }))
    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
    expect(within(form()).getByRole('button', { name: 'Отправка…' })).toBeDisabled()
    gate.release()
    expect(await within(block()).findByRole('status')).toHaveTextContent('Предложение отправлено')
  })
})

describe('Предложения сотрудников: ошибки и повтор', () => {
  async function fillAndSend(user: ReturnType<typeof userEvent.setup>, category = 'Поломка') {
    await user.click(within(block()).getByRole('button', { name: 'Предложить причину' }))
    await user.click(within(form()).getByRole('radio', { name: category }))
    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
  }

  it('повтор после обрыва связи — тот же ключ, сервер отдаёт сохранённое (200), второго предложения нет', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    // первая отправка дошла до сервера, но ответ потерялся
    const post = server.routes[`POST ${EVENT}/proposals`] as (req: RecordedRequest) => MockReply
    server.routes[`POST ${EVENT}/proposals`] = (req) => {
      const r = post(req)
      return server.st.posts.length === 1 ? { networkError: true } : r
    }
    await openCard(server.routes)
    await fillAndSend(user)
    expect(await within(form()).findByRole('alert')).toHaveTextContent(
      'Нет связи с сервером. Повторная отправка не создаст второе предложение.',
    )
    expect(within(form()).queryByRole('button', { name: 'Обновить карточку' })).not.toBeInTheDocument()

    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
    expect(await within(block()).findByRole('status')).toHaveTextContent('Предложение отправлено')
    const [first, retry] = server.st.posts
    expect(retry.headers['idempotency-key']).toBe(first.headers['idempotency-key'])
    expect(server.st.proposals).toHaveLength(1)
    await waitFor(() => expect(within(block()).getAllByText(/Предлагает:/)).toHaveLength(1))

    // следующее предложение после успеха — уже новое намерение и новый ключ
    await fillAndSend(user, 'Иное')
    await waitFor(() => expect(server.st.posts).toHaveLength(3))
    expect(server.st.posts[2].headers['idempotency-key']).not.toBe(first.headers['idempotency-key'])
  })

  it('после обрыва связи сменили категорию — ключ новый: сервер связывает ключ с содержимым', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    server.st.failures.push({ networkError: true })
    await openCard(server.routes)
    await fillAndSend(user)
    await within(form()).findByRole('alert')
    await user.click(within(form()).getByRole('radio', { name: 'Иное' }))
    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
    await waitFor(() => expect(server.st.posts).toHaveLength(2))
    const [failed, changed] = server.st.posts
    expect(changed.body).toMatchObject({ category: 'other' })
    expect(changed.headers['idempotency-key']).toMatch(UUID)
    expect(changed.headers['idempotency-key']).not.toBe(failed.headers['idempotency-key'])
  })

  it('409 idempotency_conflict — понятный текст, «Обновить карточку», следующая отправка с новым ключом', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    server.st.failures.push(errorReply(409, 'idempotency_conflict', 'С этим ключом уже сохранено другое предложение.'))
    const { fetch } = await openCard(server.routes)
    await fillAndSend(user)
    expect(await within(form()).findByRole('alert')).toHaveTextContent(
      'Первая отправка уже дошла до сервера с другим содержимым.',
    )
    await user.click(within(form()).getByRole('button', { name: 'Обновить карточку' }))
    await waitFor(() => expect(fetch.callsTo('GET', EVENT)).toHaveLength(2))

    await user.click(within(form()).getByRole('button', { name: 'Отправить предложение' }))
    await waitFor(() => expect(server.st.posts).toHaveLength(2))
    expect(server.st.posts[1].headers['idempotency-key']).not.toBe(server.st.posts[0].headers['idempotency-key'])
  })

  it('422 invalid_evidence — текст сервера и просьба отметить свидетельства заново', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    server.st.failures.push(
      errorReply(422, 'invalid_evidence', 'Выберите действующие свидетельства этой остановки без повторов.'),
    )
    await openCard(server.routes)
    await fillAndSend(user)
    const alert = await within(form()).findByRole('alert')
    expect(alert).toHaveTextContent('Выберите действующие свидетельства этой остановки без повторов.')
    expect(alert).toHaveTextContent('обновите карточку и отметьте их заново')
    expect(within(alert).getByRole('button', { name: 'Обновить карточку' })).toBeInTheDocument()
  })

  it('403 — текст сервера; после обновления карточки без права форма исчезает', async () => {
    const user = userEvent.setup()
    const server = proposalServer()
    server.st.failures.push(errorReply(403, 'forbidden', 'Недостаточно прав для этого станка.'))
    const { fetch } = await openCard(server.routes)
    await fillAndSend(user)
    expect(await within(form()).findByRole('alert')).toHaveTextContent('Недостаточно прав для этого станка.')

    // мок копирует таблицу маршрутов при рендере, поэтому подменяем ответ в его собственной таблице
    fetch.routes[`GET ${EVENT}`] = reply(
      makeEventDetail({ permissions: { propose: false, decide: false, ask_ai: false, raw_read: true } }),
    )
    await user.click(within(form()).getByRole('button', { name: 'Обновить карточку' }))
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: /Предложения сотрудников/ })).not.toBeInTheDocument(),
    )
  })
})
