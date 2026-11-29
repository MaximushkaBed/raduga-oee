/**
 * Экран 04 «Замедление цикла» целиком, через маршруты `App`: шапка с листанием эпизодов, сводка,
 * таблица циклов, записи об интервале с правкой своего наблюдения и форма нового наблюдения.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { EpisodeDetail } from './episode/types'
import { at, cycleRun } from '../test/fixtures'
import { episodeControllerMessage, makeEpisodeDetail, userNote } from '../test/data/episode'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockRoutes } from '../test/test-utils'

const ORG = '/api/v1/organizations/demo'
const EPISODE_1 = `${ORG}/shifts/shift-s01/episodes/1`
const ROUTE = '/shifts/shift-s01/cycles?source=training-01&episode=1'
const OPERATOR = makeCaps(['production.read', 'notes.create'])

function episodeRoutes(d: EpisodeDetail = makeEpisodeDetail()): MockRoutes {
  return { [`GET ${EPISODE_1}`]: reply(d) }
}

async function openEpisode(routes: MockRoutes, route = ROUTE) {
  const r = renderApp(route, { caps: OPERATOR, routes })
  await screen.findByRole('heading', { level: 1, name: 'Замедление цикла' })
  return r
}

const location = () => screen.getByTestId('location').textContent
const side = () => screen.getByRole('heading', { name: 'Что можно сделать' }).closest('aside') as HTMLElement
const cyclesTable = () =>
  screen.getByRole('columnheader', { name: 'Завершение цикла' }).closest('table') as HTMLTableElement
/**
 * Строки тела таблицы циклов как массивы текстов ячеек. Через DOM, а не ролями: на 60 строках
 * поиск по ролям заметно медленнее, а структуру таблицы проверяют заголовки столбцов.
 */
const tableRows = () => Array.from(cyclesTable().tBodies[0].rows, (tr) => Array.from(tr.cells, (td) => td.textContent))

describe('EpisodePage: шапка и листание эпизодов', () => {
  it('интервал, контекст закрытой смены только для чтения и «1 из 4»', async () => {
    await openEpisode(episodeRoutes())
    expect(screen.getByText('Замедление во время работы')).toBeInTheDocument()
    expect(screen.getByText(/Интервал:/)).toHaveTextContent('Интервал: 08:43:30–09:23:30')
    const context = screen.getByLabelText('Контекст смены (только просмотр)')
    expect(within(context).getByText('TPA-01')).toBeInTheDocument()
    expect(within(context).getByText('Крышка 38 мм')).toBeInTheDocument()
    expect(within(context).getByText('2 гнезда')).toBeInTheDocument()
    expect(within(context).getByText('1 ноября 2026 г.')).toBeInTheDocument()
    // норматив закрытой смены здесь не меняется — в контексте нет полей ввода
    expect(within(context).queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByText('1 из 4')).toBeInTheDocument()
  })

  it('на первом эпизоде «предыдущий» недоступен; «следующий» меняет адрес без новой записи в истории', async () => {
    const user = userEvent.setup()
    const second = makeEpisodeDetail({
      episode: { ...makeEpisodeDetail().episode, index: 2, start: at('11:00:00'), end: at('11:20:00') },
      prev: 1,
      next: 3,
    })
    const { fetch } = await openEpisode({
      ...episodeRoutes(),
      [`GET ${ORG}/shifts/shift-s01/episodes/2`]: reply(second),
    })
    expect(screen.getByRole('button', { name: 'Предыдущий эпизод' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Следующий эпизод' }))
    expect(location()).toBe('/shifts/shift-s01/cycles?source=training-01&episode=2')
    expect(await screen.findByText('2 из 4')).toBeInTheDocument()
    expect(screen.getByText(/Интервал:/)).toHaveTextContent('11:00:00–11:20:00')
    expect(fetch.callsTo('GET', `${ORG}/shifts/shift-s01/episodes/2`)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Предыдущий эпизод' })).toBeEnabled()
  })

  it('на последнем эпизоде «следующий» недоступен, «предыдущий» ведёт назад', async () => {
    const user = userEvent.setup()
    const last = makeEpisodeDetail({ episode: { ...makeEpisodeDetail().episode, index: 4 }, prev: 3, next: null })
    await openEpisode(
      {
        [`GET ${ORG}/shifts/shift-s01/episodes/4`]: reply(last),
        [`GET ${ORG}/shifts/shift-s01/episodes/3`]: reply(
          makeEpisodeDetail({ episode: { ...makeEpisodeDetail().episode, index: 3 }, prev: 2, next: 4 }),
        ),
      },
      '/shifts/shift-s01/cycles?source=training-01&episode=4',
    )
    expect(screen.getByRole('button', { name: 'Следующий эпизод' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Предыдущий эпизод' }))
    expect(location()).toBe('/shifts/shift-s01/cycles?source=training-01&episode=3')
    expect(await screen.findByText('3 из 4')).toBeInTheDocument()
  })

  it('без ?episode= открывается первый эпизод', async () => {
    const { fetch } = await openEpisode(episodeRoutes(), '/shifts/shift-s01/cycles?source=training-01')
    expect(fetch.callsTo('GET', EPISODE_1)).toHaveLength(1)
  })

  it('возврат к обзору и крошка сохраняют источник', async () => {
    await openEpisode(episodeRoutes())
    const back = screen.getByRole('link', { name: /К обзору смены/ })
    expect(back).toHaveAttribute('href', '/shifts/shift-s01?source=training-01')
    expect(screen.getByRole('link', { name: 'Смена S01' })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01',
    )
  })

  it('404 — общий текст ErrorBox, без подробностей сервера', async () => {
    renderApp(ROUTE, {
      caps: OPERATOR,
      routes: { [`GET ${EPISODE_1}`]: errorReply(404, 'not_found', 'Эпизод 1 не найден') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
    expect(screen.queryByText('Эпизод 1 не найден')).not.toBeInTheDocument()
  })

  it('пока эпизод грузится — индикатор загрузки', async () => {
    renderApp(ROUTE, {
      caps: OPERATOR,
      routes: { [`GET ${EPISODE_1}`]: { ...reply(makeEpisodeDetail()), delay: 300 } },
    })
    // «Загрузка…» внутри оболочки экрана, а не общая загрузка сессии
    await waitFor(() => expect(screen.getByRole('main')).toHaveTextContent('Загрузка…'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Замедление цикла' })).toBeInTheDocument()
  })
})

describe('EpisodePage: сводка, график и таблица циклов', () => {
  it('шесть показателей эпизода — как их посчитал сервер', async () => {
    await openEpisode(
      episodeRoutes(makeEpisodeDetail({ episode: { ...makeEpisodeDetail().episode, avg_duration_s: 39.6 } })),
    )
    const stat = (label: string) => screen.getByText(label).previousElementSibling
    // фактический цикл только округляется для показа
    expect(stat('Фактический цикл')).toHaveTextContent('40 с')
    expect(stat('Идеальный цикл')).toHaveTextContent('30 с')
    expect(stat('Циклов')).toHaveTextContent('60')
    expect(stat('Произведено')).toHaveTextContent('120 шт')
    expect(stat('Потери идеального времени')).toHaveTextContent('10 мин')
    expect(stat('Эквивалент потери темпа')).toHaveTextContent('40 шт')
  })

  it('график — окно «эпизод ±10 минут» с нормативом', async () => {
    await openEpisode(episodeRoutes())
    expect(screen.getByRole('img', { name: 'Циклы 08:33–09:33, идеальный цикл 30 с' })).toBeInTheDocument()
    expect(screen.getByText(/Показан эпизод и по 10 минут до и после него/)).toHaveTextContent(
      'Эпизод — не меньше 10 циклов подряд',
    )
  })

  it('таблица — первые 6 циклов: номер, завершение с секундами, длительность, выпуск', async () => {
    await openEpisode(episodeRoutes())
    expect(screen.getByText('Показаны 6 из 60 циклов эпизода')).toBeInTheDocument()
    expect(tableRows()).toEqual([
      ['88', '08:44:10', '40 с', '2 шт'],
      ['89', '08:44:50', '40 с', '2 шт'],
      ['90', '08:45:30', '40 с', '2 шт'],
      ['91', '08:46:10', '40 с', '2 шт'],
      ['92', '08:46:50', '40 с', '2 шт'],
      ['93', '08:47:30', '40 с', '2 шт'],
    ])
  })

  it('«Показать все 60» раскрывает таблицу, «Свернуть» — сворачивает', async () => {
    const user = userEvent.setup()
    await openEpisode(episodeRoutes())
    await user.click(screen.getByRole('button', { name: 'Показать все 60' }))
    expect(tableRows()).toHaveLength(60)
    expect(screen.getByText('Показаны 60 из 60 циклов эпизода')).toBeInTheDocument()
    expect(tableRows().at(-1)?.[0]).toBe('147')
    await user.click(screen.getByRole('button', { name: 'Свернуть' }))
    expect(tableRows()).toHaveLength(6)
  })

  it('листание эпизодов сворачивает раскрытую таблицу', async () => {
    const user = userEvent.setup()
    await openEpisode({
      ...episodeRoutes(makeEpisodeDetail({ next: 2 })),
      [`GET ${ORG}/shifts/shift-s01/episodes/2`]: reply(
        makeEpisodeDetail({ episode: { ...makeEpisodeDetail().episode, index: 2 }, prev: 1, next: 3 }),
      ),
    })
    await user.click(screen.getByRole('button', { name: 'Показать все 60' }))
    await user.click(screen.getByRole('button', { name: 'Следующий эпизод' }))
    await screen.findByText('2 из 4')
    expect(tableRows()).toHaveLength(6)
  })

  it('циклов не больше шести — кнопки раскрытия нет', async () => {
    const cycles = cycleRun(88, at('08:44:10'), 4, 40)
    await openEpisode(episodeRoutes(makeEpisodeDetail({ cycles })))
    expect(screen.getByText('Показаны 4 из 4 циклов эпизода')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Показать все/ })).not.toBeInTheDocument()
  })
})

describe('EpisodePage: окно графика', () => {
  const CYCLES = `${ORG}/shifts/shift-s01/cycles`
  const EPISODES = `${ORG}/shifts/shift-s01/episodes`
  const neighbour = {
    ...makeEpisodeDetail().episode,
    index: 2,
    start: at('09:40:00'),
    end: at('09:50:00'),
    avg_duration_s: 36,
  }
  const windowRoutes = (): MockRoutes => ({
    ...episodeRoutes(),
    [`GET ${CYCLES}`]: (req) =>
      req.search.get('cursor')
        ? reply({ data: cycleRun(300, at('09:40:30'), 2, 36), next_cursor: null })
        : reply({ data: cycleRun(10, at('08:14:00'), 3, 30), next_cursor: 12 }),
    [`GET ${EPISODES}`]: reply({ data: [makeEpisodeDetail().episode, neighbour], method: 'm' }),
  })
  const windowGroup = () => screen.getByRole('group', { name: 'Окно графика' })

  it('±10 мин по умолчанию: циклы из карточки, ленту не читаем; соседей ищем в том же окне', async () => {
    const { fetch } = await openEpisode(windowRoutes())
    expect(within(windowGroup()).getByRole('button', { name: '±10 мин' })).toHaveAttribute('aria-pressed', 'true')
    expect(fetch.callsTo('GET', CYCLES)).toHaveLength(0)
    await waitFor(() => expect(fetch.callsTo('GET', EPISODES)).toHaveLength(1))
    const q = fetch.callsTo('GET', EPISODES)[0].search
    expect([q.get('start'), q.get('end')]).toEqual([at('08:33:30'), at('09:33:30')])
  })

  it('±30 мин: адрес ?win=30, лента по страницам с тем же окном и курсором, график шире', async () => {
    const user = userEvent.setup()
    const { fetch } = await openEpisode(windowRoutes())
    await user.click(within(windowGroup()).getByRole('button', { name: '±30 мин' }))
    expect(location()).toBe('/shifts/shift-s01/cycles?source=training-01&episode=1&win=30')
    expect(await screen.findByRole('img', { name: 'Циклы 08:13–09:53, идеальный цикл 30 с' })).toBeInTheDocument()
    const calls = fetch.callsTo('GET', CYCLES).map((c) => c.search)
    expect(calls.map((q) => [q.get('limit'), q.get('cursor')])).toEqual([
      ['500', null],
      ['500', '12'],
    ])
    expect(calls[1].get('start')).toBe(calls[0].get('start'))
    expect(calls[1].get('end')).toBe(calls[0].get('end'))
  })

  it('соседнее замедление в окне — полоса-кнопка открывает его эпизод с тем же окном', async () => {
    const user = userEvent.setup()
    await openEpisode(
      {
        ...windowRoutes(),
        [`GET ${ORG}/shifts/shift-s01/episodes/2`]: reply(makeEpisodeDetail({ episode: neighbour, prev: 1, next: 3 })),
      },
      `${ROUTE}&win=30`,
    )
    expect(await screen.findByText(/Других замедлений в окне: 1/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Замедление 2: 09:40–09:50/ }))
    expect(location()).toBe('/shifts/shift-s01/cycles?source=training-01&episode=2&win=30')
    expect(await screen.findByText('2 из 4')).toBeInTheDocument()
  })

  it('список эпизодов недоступен — на графике только текущий эпизод, ошибки нет', async () => {
    await openEpisode(
      { ...windowRoutes(), [`GET ${EPISODES}`]: errorReply(403, 'forbidden', 'нет') },
      `${ROUTE}&win=60`,
    )
    expect(await screen.findByText(/Показан эпизод и по часу до и после него/)).toBeInTheDocument()
    expect(screen.queryByText(/Других замедлений/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('лента не загрузилась — ошибка с «Повторить», остальной экран работает', async () => {
    const user = userEvent.setup()
    const { fetch } = await openEpisode(
      { ...windowRoutes(), [`GET ${CYCLES}`]: errorReply(500, 'internal', 'сбой') },
      `${ROUTE}&win=shift`,
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText('Загружаем циклы окна…')).toBeNull()
    expect(cyclesTable()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    await waitFor(() => expect(fetch.callsTo('GET', CYCLES).length).toBeGreaterThanOrEqual(2))
  })
})

describe('EpisodePage: записи об интервале', () => {
  it('записей нет — «Причина не установлена»', async () => {
    await openEpisode(episodeRoutes())
    expect(within(side()).getByRole('heading', { name: 'Причина не установлена' })).toBeInTheDocument()
    expect(side()).toHaveTextContent('Сообщений контроллера и записей мастера об этом интервале нет.')
  })

  it('сообщение станка, журнал мастера и наблюдение сотрудника — с автором и временем', async () => {
    const imported = userNote({
      origin: 'import',
      record_id: 'mn-3',
      note_id: undefined,
      revision: undefined,
      author: null,
      created_at: null,
      editable: false,
      text: 'Подняли температуру формы',
    })
    await openEpisode(
      episodeRoutes(makeEpisodeDetail({ evidence: [episodeControllerMessage(), imported, userNote({ revision: 2 })] })),
    )
    expect(within(side()).getByRole('heading', { name: 'Записи об интервале' })).toBeInTheDocument()
    // причина не угадывается — экран прямо говорит, что это наблюдения людей
    expect(side()).toHaveTextContent('Причина замедления не классифицируется автоматически')
    const [machine, journal, note] = within(side()).getAllByRole('listitem')
    expect(machine).toHaveTextContent('Станок · 08:44:02')
    expect(machine).toHaveTextContent('Температура формы выше нормы')
    expect(journal).toHaveTextContent('Мастер (журнал) · 08:43–09:23')
    expect(journal).not.toHaveTextContent('добавлено')
    expect(note).toHaveTextContent('Оператор Петрова · 08:43–09:23')
    expect(note).toHaveTextContent(/добавлено 1 нояб\.?, 09:30/)
    expect(note).toHaveTextContent('версия 2')
    // править можно только своё наблюдение, импорт и сообщения станка неизменны (ADR-0003)
    expect(within(machine).queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument()
    expect(within(journal).queryByRole('button', { name: 'Изменить' })).not.toBeInTheDocument()
    expect(within(note).getByRole('button', { name: 'Изменить' })).toBeInTheDocument()
  })

  it('первая версия наблюдения не помечается «версия 1»', async () => {
    await openEpisode(episodeRoutes(makeEpisodeDetail({ evidence: [userNote()] })))
    expect(side()).not.toHaveTextContent('версия')
  })

  it('правка своего наблюдения сохраняется новой версией с expected_revision и перечитывает эпизод', async () => {
    const user = userEvent.setup()
    let evidence = [userNote()]
    const { fetch } = await openEpisode({
      [`GET ${EPISODE_1}`]: () => reply(makeEpisodeDetail({ evidence })),
      [`POST ${ORG}/notes/n-1/revisions`]: (req) => {
        evidence = [userNote({ revision: 2, text: (req.body as { comment: string }).comment })]
        return reply({ id: 'n-1', revision: 2 }, 201)
      },
    })
    await user.click(within(side()).getByRole('button', { name: 'Изменить' }))
    const editor = within(side()).getByRole('textbox')
    const save = within(side()).getByRole('button', { name: 'Сохранить новую версию' })
    expect(editor).toHaveValue('Форма перегрелась, цикл увеличили вручную')
    // без изменений сохранять нечего
    expect(save).toBeDisabled()

    await user.clear(editor)
    await user.type(editor, '   ')
    expect(save).toBeDisabled()
    await user.clear(editor)
    await user.type(editor, 'Форма перегрелась, увеличили охлаждение')
    await user.click(save)

    await waitFor(() => expect(side()).toHaveTextContent('версия 2'))
    expect(side()).toHaveTextContent('Форма перегрелась, увеличили охлаждение')
    expect(within(side()).queryByRole('textbox')).not.toBeInTheDocument()
    const [req] = fetch.callsTo('POST', `${ORG}/notes/n-1/revisions`)
    expect(req.body).toEqual({ comment: 'Форма перегрелась, увеличили охлаждение', expected_revision: 1 })
    expect(fetch.callsTo('GET', EPISODE_1)).toHaveLength(2)
  })

  it('параллельная правка (409) — текст сервера, правка не теряется', async () => {
    const user = userEvent.setup()
    await openEpisode({
      ...episodeRoutes(makeEpisodeDetail({ evidence: [userNote()] })),
      [`POST ${ORG}/notes/n-1/revisions`]: errorReply(409, 'revision_conflict', 'Наблюдение уже изменили.'),
    })
    await user.click(within(side()).getByRole('button', { name: 'Изменить' }))
    await user.type(within(side()).getByRole('textbox'), ' Дополнение.')
    await user.click(within(side()).getByRole('button', { name: 'Сохранить новую версию' }))
    expect(await within(side()).findByText('Наблюдение уже изменили.')).toBeInTheDocument()
    expect(within(side()).getByRole('textbox')).toHaveValue('Форма перегрелась, цикл увеличили вручную Дополнение.')
  })

  it('«Отмена» правки возвращает исходный текст', async () => {
    const user = userEvent.setup()
    const { fetch } = await openEpisode(episodeRoutes(makeEpisodeDetail({ evidence: [userNote()] })))
    await user.click(within(side()).getByRole('button', { name: 'Изменить' }))
    await user.type(within(side()).getByRole('textbox'), ' черновик')
    // в боковой панели две «Отмены» не появляются: форма наблюдения закрыта
    await user.click(within(side()).getByRole('button', { name: 'Отмена' }))
    expect(within(side()).queryByRole('textbox')).not.toBeInTheDocument()
    expect(side()).not.toHaveTextContent('черновик')
    await user.click(within(side()).getByRole('button', { name: 'Изменить' }))
    expect(within(side()).getByRole('textbox')).toHaveValue('Форма перегрелась, цикл увеличили вручную')
    expect(fetch.callsTo('POST', `${ORG}/notes/n-1/revisions`)).toHaveLength(0)
  })

  it('«Все эпизоды» возвращает обзор смены на вкладку циклов с этим эпизодом', async () => {
    await openEpisode(episodeRoutes())
    expect(within(side()).getByRole('link', { name: /Все эпизоды/ })).toHaveAttribute(
      'href',
      '/shifts/shift-s01?source=training-01&tab=cycles&episode=1',
    )
  })
})

describe('EpisodePage: новое наблюдение (NoteForm)', () => {
  const startInput = () => within(side()).getByLabelText('С')
  const endInput = () => within(side()).getByLabelText('По')
  const commentInput = () => within(side()).getByRole('textbox', { name: /Что наблюдали/ })
  const saveButton = () => within(side()).getByRole('button', { name: 'Сохранить наблюдение' })

  async function openForm(routes: MockRoutes) {
    const user = userEvent.setup()
    const r = await openEpisode(routes)
    await user.click(within(side()).getByRole('button', { name: 'Добавить наблюдение' }))
    return { ...r, user }
  }

  it('без права notes_create формы нет — только пояснение, кто может добавлять', async () => {
    await openEpisode(episodeRoutes(makeEpisodeDetail({ permissions: { notes_create: false, raw_read: false } })))
    expect(within(side()).queryByRole('button', { name: 'Добавить наблюдение' })).not.toBeInTheDocument()
    expect(side()).toHaveTextContent(
      'Добавлять наблюдения могут мастер, оператор, технолог, наладчик и ОТК этого станка.',
    )
  })

  it('форма открывается с границами эпизода; сохранить нельзя без текста', async () => {
    const { user } = await openForm(episodeRoutes())
    expect(startInput()).toHaveValue('08:43:30')
    expect(endInput()).toHaveValue('09:23:30')
    expect(saveButton()).toBeDisabled()
    await user.type(commentInput(), '   ')
    // одни пробелы — не наблюдение
    expect(saveButton()).toBeDisabled()
    await user.type(commentInput(), 'Перегрев')
    expect(saveButton()).toBeEnabled()
    expect(side()).toHaveTextContent('Исходные данные станка не меняются.')
  })

  it('отправка — POST /notes со сменой и ISO-интервалом по Алматы; форма закрывается, эпизод перечитывается', async () => {
    let evidence: EpisodeDetail['evidence'] = []
    const { user, fetch } = await openForm({
      [`GET ${EPISODE_1}`]: () => reply(makeEpisodeDetail({ evidence })),
      [`POST ${ORG}/notes`]: (req) => {
        evidence = [userNote({ text: (req.body as { comment: string }).comment })]
        return reply({ id: 'n-1' }, 201)
      },
    })
    // поле времени может отдать ЧЧ:ММ без секунд — тогда в запрос уходит ЧЧ:ММ:00
    fireEvent.change(startInput(), { target: { value: '08:50' } })
    fireEvent.change(endInput(), { target: { value: '09:10:15' } })
    await user.type(commentInput(), 'Форма перегрелась, цикл увеличили вручную')
    await user.click(saveButton())

    await waitFor(() => expect(within(side()).queryByRole('textbox')).not.toBeInTheDocument())
    expect(fetch.callsTo('POST', `${ORG}/notes`)[0].body).toEqual({
      shift_id: 'shift-s01',
      start: '2026-11-01T08:50:00+05:00',
      end: '2026-11-01T09:10:15+05:00',
      comment: 'Форма перегрелась, цикл увеличили вручную',
    })
    expect(await within(side()).findByText('Форма перегрелась, цикл увеличили вручную')).toBeInTheDocument()
    expect(fetch.callsTo('GET', EPISODE_1)).toHaveLength(2)
    expect(within(side()).getByRole('button', { name: 'Добавить наблюдение' })).toBeInTheDocument()
  })

  it('Enter в поле времени отправляет форму так же, как кнопка', async () => {
    const { user, fetch } = await openForm({
      ...episodeRoutes(),
      [`POST ${ORG}/notes`]: reply({ id: 'n-1' }, 201),
    })
    await user.type(commentInput(), 'Перегрев')
    fireEvent.submit(startInput().closest('form')!)
    await waitFor(() => expect(fetch.callsTo('POST', `${ORG}/notes`)).toHaveLength(1))
    await waitFor(() => expect(fetch.callsTo('GET', EPISODE_1)).toHaveLength(2))
  })

  it('ошибка сервера — текст в форме, введённое не теряется, можно повторить', async () => {
    const { user } = await openForm({
      ...episodeRoutes(),
      [`POST ${ORG}/notes`]: errorReply(422, 'validation_error', 'Интервал должен лежать внутри смены.'),
    })
    await user.type(commentInput(), 'Перегрев')
    await user.click(saveButton())
    expect(await within(side()).findByRole('alert')).toHaveTextContent('Интервал должен лежать внутри смены.')
    expect(commentInput()).toHaveValue('Перегрев')
    expect(saveButton()).toBeEnabled()
  })

  it('сетевая ошибка — понятный текст вместо исключения', async () => {
    const { user } = await openForm({ ...episodeRoutes(), [`POST ${ORG}/notes`]: { networkError: true } })
    await user.type(commentInput(), 'Перегрев')
    await user.click(saveButton())
    expect(await within(side()).findByRole('alert')).toHaveTextContent('Нет связи с сервером.')
  })

  it('пока наблюдение сохраняется, кнопка заблокирована и подписана «Сохранение…»', async () => {
    const { user } = await openForm({
      ...episodeRoutes(),
      [`POST ${ORG}/notes`]: { ...errorReply(500, 'error', 'Сбой'), delay: 300 },
    })
    await user.type(commentInput(), 'Перегрев')
    await user.click(saveButton())
    expect(within(side()).getByRole('button', { name: 'Сохранение…' })).toBeDisabled()
    expect(await within(side()).findByRole('alert')).toHaveTextContent('Сбой')
  })

  it('«Отмена» закрывает форму без запроса; повторное открытие — с чистым текстом', async () => {
    const { user, fetch } = await openForm(episodeRoutes())
    await user.type(commentInput(), 'Черновик')
    await user.click(within(side()).getByRole('button', { name: 'Отмена' }))
    expect(within(side()).queryByRole('textbox')).not.toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/notes`)).toHaveLength(0)
    await user.click(within(side()).getByRole('button', { name: 'Добавить наблюдение' }))
    expect(commentInput()).toHaveValue('')
  })

  it('листание на другой эпизод закрывает открытую форму', async () => {
    const { user } = await openForm({
      ...episodeRoutes(),
      [`GET ${ORG}/shifts/shift-s01/episodes/2`]: reply(
        makeEpisodeDetail({ episode: { ...makeEpisodeDetail().episode, index: 2 }, prev: 1, next: 3 }),
      ),
    })
    await user.click(screen.getByRole('button', { name: 'Следующий эпизод' }))
    await screen.findByText('2 из 4')
    expect(within(side()).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(side()).getByRole('button', { name: 'Добавить наблюдение' })).toBeInTheDocument()
  })
})
