/**
 * Экран 14 «Помощь» и статья справки. Главное: поиск идёт на сервер с паузой и хранится в адресе;
 * демонстрации честно неактивны; статью читает любой участник, а кнопка действия активна только
 * при праве — иначе названы роли, которым оно доступно; путь действия не уводит с сайта.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply } from '../test/test-utils'
import type { Article, ArticleSummary } from './help/help'

const LIST = '/api/v1/help/articles'

const summary = (slug: string, title: string, text: string): ArticleSummary => ({
  id: slug,
  slug,
  version: 1,
  updated_at: '2026-11-30',
  language: 'ru',
  type: 'article',
  title,
  summary: text,
})
const OEE = summary('oee', 'Как считается OEE', 'Доступность, производительность и качество.')
const CSV = summary('csv-import', 'Загрузить CSV', 'Проверка и повторный импорт.')

const article = (overrides: Partial<Article> = {}): Article => ({
  ...summary('members', 'Участники и права', 'Роли и область станков.'),
  content: ['Каждое назначение определяет роль и область.', 'Мастер подтверждает причину остановки.'],
  related_actions: [
    {
      title: 'Открыть участников',
      path: '/settings/members',
      permission: 'org.members.read',
      roles: ['Владелец', 'Администратор'],
    },
  ],
  ...overrides,
})

describe('HelpPage: каталог', () => {
  it('инструкции ведут в статьи; учебные сессии сотрудника без demos.use недоступны', async () => {
    renderApp('/help', { routes: { [`GET ${LIST}`]: reply({ data: [OEE, CSV], total: 2 }) } })
    const row = await screen.findByRole('link', { name: /Как считается OEE/ })
    expect(row).toHaveAttribute('href', '/help/oee')
    expect(screen.getByRole('link', { name: /Загрузить CSV/ })).toHaveAttribute('href', '/help/csv-import')
    const demos = screen.getByRole('region', { name: 'Попробовать на примере' })
    expect(within(demos).getByRole('button', { name: 'Начать: 21 день работы станка' })).toBeDisabled()
    // по умолчанию в caps нет demos.use
    expect(within(demos).getByRole('button', { name: 'Начать: Разбор смены S01' })).toBeDisabled()
    expect(within(demos).getByRole('button', { name: 'Начать: Когда не хватает данных' })).toBeDisabled()
    expect(demos).toHaveTextContent('S10: 100 минут без связи · 3 шага')
    expect(screen.getByRole('link', { name: 'Помощь' })).toHaveClass('active')
  })

  it('«Начать» открывает личную копию тура в текущей организации и ведёт на её текущий шаг', async () => {
    const { fetch } = renderApp('/help', {
      caps: makeCaps(['production.read', 'demos.use']),
      routes: {
        [`GET ${LIST}`]: reply({ data: [OEE], total: 1 }),
        'POST /api/v1/demo/sessions': reply({ id: 'tour-9', current_step: 3 }, 200),
      },
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Начать: Разбор смены S01' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/demo/sessions/tour-9/steps/3'))
    expect(fetch.callsTo('POST', '/api/v1/demo/sessions')[0].body).toEqual({ tour: 's01', organization: 'demo' })
  })

  it('гость открывает личный пример без организации и возвращается к текущему шагу', async () => {
    const { fetch } = renderApp('/help', {
      me: null,
      routes: {
        [`GET ${LIST}`]: reply({ data: [], total: 0 }),
        'POST /api/v1/demo/sessions': reply({ id: 'tour-21', current_step: 3 }),
      },
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Начать: 21 день работы станка' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/demo/sessions/tour-21/steps/3'))
    expect(fetch.callsTo('POST', '/api/v1/demo/sessions')[0].body).toEqual({ tour: 'days21' })
  })

  it('отказ сервера при старте тура — текст ошибки, кнопка снова доступна', async () => {
    renderApp('/help', {
      caps: makeCaps(['demos.use']),
      routes: {
        [`GET ${LIST}`]: reply({ data: [OEE], total: 1 }),
        'POST /api/v1/demo/sessions': errorReply(503, 'demo_dataset_unavailable', 'Учебный набор временно недоступен.'),
      },
    })
    await userEvent.click(await screen.findByRole('button', { name: 'Начать: Разбор смены S01' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Учебный набор временно недоступен.')
    expect(screen.getByRole('button', { name: 'Начать: Разбор смены S01' })).toBeEnabled()
  })

  it('поиск: запрос уходит на сервер после паузы и попадает в адрес; демонстрации скрыты', async () => {
    const { fetch } = renderApp('/help', {
      routes: {
        [`GET ${LIST}`]: (req) =>
          reply(req.search.get('q') === 'csv' ? { data: [CSV], total: 1 } : { data: [OEE, CSV], total: 2 }),
      },
    })
    await screen.findByRole('link', { name: /Как считается OEE/ })
    await userEvent.type(screen.getByRole('searchbox', { name: 'Поиск по справке' }), 'csv')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/help?q=csv'))
    await waitFor(() => expect(screen.queryByRole('link', { name: /Как считается OEE/ })).toBeNull())
    expect(screen.getByRole('link', { name: /Загрузить CSV/ })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Попробовать на примере' })).toBeNull()
    // по одному запросу на исходный список и на итоговую строку — не по запросу на каждую букву
    expect(fetch.callsTo('GET', LIST).map((c) => c.search.get('q'))).toEqual([null, 'csv'])
    // только статьи: демонстрации каталог отдаёт отдельно, по `type=demo`
    expect(fetch.callsTo('GET', LIST).map((c) => c.search.get('type'))).toEqual(['article', 'article'])
  })

  it('при сбое поиска убирает старые статьи и позволяет повторить запрос', async () => {
    let failed = false
    renderApp('/help', {
      routes: {
        [`GET ${LIST}`]: (req) => {
          if (!req.search.get('q')) return reply({ data: [OEE], total: 1 })
          if (failed) return reply({ data: [CSV], total: 1 })
          failed = true
          return errorReply(503, 'unavailable', 'Справка временно недоступна.')
        },
      },
    })
    await screen.findByRole('link', { name: /Как считается OEE/ })
    await userEvent.type(screen.getByRole('searchbox'), 'csv')
    expect(await screen.findByRole('alert')).toHaveTextContent('Справка временно недоступна.')
    expect(screen.queryByRole('link', { name: /Как считается OEE/ })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(await screen.findByRole('link', { name: /Загрузить CSV/ })).toHaveAttribute('href', '/help/csv-import?q=csv')
  })

  it('пустой результат — подсказка, что искать', async () => {
    renderApp('/help?q=xyz', { routes: { [`GET ${LIST}`]: reply({ data: [], total: 0 }) } })
    expect(await screen.findByRole('heading', { name: 'Ничего не нашлось' })).toBeInTheDocument()
    expect(screen.getByText(/По запросу «xyz» инструкций нет/)).toBeInTheDocument()
    expect(screen.getByRole('searchbox')).toHaveValue('xyz')
  })

  it('ошибка сервера — плашка с текстом', async () => {
    renderApp('/help', { routes: { [`GET ${LIST}`]: errorReply(503, 'unavailable', 'Справка временно недоступна.') } })
    expect(await screen.findByRole('alert')).toHaveTextContent('Справка временно недоступна.')
  })
})

describe('HelpArticlePage: статья', () => {
  const open = (a: Article, caps = makeCaps(['org.members.read'])) =>
    renderApp('/help/members', { caps, routes: { [`GET ${LIST}/members`]: reply(a) } })

  it('текст, редакция и активная кнопка действия при праве', async () => {
    open(article())
    expect(await screen.findByRole('heading', { level: 1, name: 'Участники и права' })).toBeInTheDocument()
    expect(screen.getByText('Мастер подтверждает причину остановки.')).toBeInTheDocument()
    expect(screen.getByText('Редакция 1 от 30 ноября 2026 г.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть участников' })).toHaveAttribute('href', '/settings/members')
    expect(screen.getByRole('link', { name: /Все инструкции/ })).toHaveAttribute('href', '/help')
  })

  it('без права статья читается, кнопка неактивна, названы роли с доступом', async () => {
    open(article(), makeCaps(['production.read']))
    const button = await screen.findByRole('button', { name: 'Открыть участников' })
    expect(button).toBeDisabled()
    expect(screen.getByText(/Действие доступно ролям: Владелец, Администратор\./)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Открыть участников' })).toBeNull()
  })

  it('путь действия вне приложения не превращается в ссылку', async () => {
    const evil = { title: 'Чужой сайт', path: '//evil.example', permission: 'org.members.read', roles: [] }
    open(article({ related_actions: [evil] }))
    await screen.findByRole('heading', { level: 1, name: 'Участники и права' })
    expect(screen.queryByText('Чужой сайт')).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Перейти к делу' })).toBeNull()
  })

  it('неизвестная статья — своё пустое состояние со ссылкой на каталог', async () => {
    renderApp('/help/nope', { routes: { [`GET ${LIST}/nope`]: errorReply(404, 'not_found', 'Статья не найдена.') } })
    expect(await screen.findByRole('heading', { name: 'Статья не найдена' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Открыть все инструкции' })).toHaveAttribute('href', '/help')
  })
})
