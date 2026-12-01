/**
 * Маршруты приложения: без сессии — на вход с возвратом туда, откуда пришли; стартовый экран выбирается
 * по разрешениям из `/capabilities` (это только отображение — доступ к данным решает сервер, ADR-0007).
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from './test/render-app'
import { errorReply, makeCaps, makeMe, reply, type MockReply, type RecordedRequest } from './test/test-utils'

const location = () => screen.getByTestId('location')

describe('без сессии', () => {
  it('закрытый раздел → /login, исходный адрес — в state.from', async () => {
    renderApp('/shifts/s1?source=stream-01', { me: null })
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument()
    expect(location()).toHaveTextContent('/login')
    expect(JSON.parse(location().dataset.state!)).toEqual({ from: '/shifts/s1?source=stream-01' })
  })

  it('пока сессия загружается — индикатор, а не редирект на вход', async () => {
    renderApp('/overview', { me: null, routes: { 'GET /api/v1/me': { delay: 50, status: 401 } } })
    expect(screen.getByRole('status')).toHaveTextContent('Загрузка…')
    expect(location()).toHaveTextContent('/overview')
    await screen.findByRole('heading', { name: 'Вход' })
  })

  it('вход и приглашение открываются без сессии', async () => {
    renderApp('/login', { me: null })
    expect(await screen.findByRole('heading', { name: 'Вход' })).toBeInTheDocument()
    expect(location()).toHaveTextContent('/login')
  })

  it('/settings ведёт на участников', async () => {
    renderApp('/settings', { caps: makeCaps(['org.members.read']) })
    await waitFor(() => expect(location()).toHaveTextContent('/settings/members'))
  })
})

describe('вход и возврат', () => {
  /** /me отвечает 401, пока не выполнен вход. */
  function loginFlow(from: string, login = reply({ ok: true })) {
    let signedIn = false
    const user = userEvent.setup()
    const view = renderApp(from, {
      me: null,
      routes: {
        'GET /api/v1/me': () => (signedIn ? reply(makeMe()) : errorReply(401, 'unauthorized', 'Требуется вход.')),
        'GET /api/v1/organizations/demo/capabilities': reply(makeCaps(['production.read'])),
        'POST /api/v1/auth/login': () => {
          if (!login.networkError && (login.status ?? 200) < 400) signedIn = true
          return login
        },
      },
    })
    return { user, ...view }
  }

  async function signIn(user: ReturnType<typeof userEvent.setup>, password = 'secret-pass') {
    await screen.findByRole('heading', { name: 'Вход' })
    await user.type(await screen.findByLabelText('Логин'), 'manager')
    await user.type(screen.getByLabelText('Пароль'), password)
    await user.click(screen.getByRole('button', { name: 'Войти' }))
  }

  it('после входа — обратно на исходный адрес; логин и пароль ушли JSON-ом', async () => {
    const { user, fetch } = loginFlow('/shifts?source=stream-01')
    await signIn(user)
    await waitFor(() => expect(location()).toHaveTextContent('/shifts?source=stream-01'))
    expect(fetch.callsTo('POST', '/api/v1/auth/login')[0].body).toEqual({
      username: 'manager',
      password: 'secret-pass',
    })
    // сессия перечитана: /me — до входа и после
    expect(fetch.callsTo('GET', '/api/v1/me').length).toBeGreaterThanOrEqual(2)
  })

  it('без исходного адреса — на стартовый экран по разрешениям', async () => {
    const { user } = loginFlow('/login')
    await signIn(user)
    await waitFor(() => expect(location()).toHaveTextContent('/overview'))
  })

  it('неверный пароль — текст сервера, остаёмся на входе, кнопка снова доступна', async () => {
    const { user } = loginFlow('/login', errorReply(401, 'invalid_credentials', 'Неверный логин или пароль.'))
    await signIn(user, 'wrong')
    expect(await screen.findByRole('alert')).toHaveTextContent('Неверный логин или пароль.')
    expect(location()).toHaveTextContent('/login')
    expect(screen.getByRole('button', { name: 'Войти' })).toBeEnabled()
  })

  it('сервер недоступен — «Нет связи с сервером.»', async () => {
    const { user } = loginFlow('/login', { networkError: true })
    await signIn(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи с сервером.')
  })

  it('во время входа кнопка заблокирована и подписана «Вход…» — повторной отправки нет', async () => {
    const { user, fetch } = loginFlow('/login')
    // ответ на вход приходит, только когда тест его отпустит: состояние «идёт вход» проверяется без гонки
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const original = fetch.routes['POST /api/v1/auth/login'] as (req: RecordedRequest) => MockReply
    fetch.routes['POST /api/v1/auth/login'] = async (req) => {
      await gate
      return original(req)
    }
    await signIn(user)
    expect(screen.getByRole('button', { name: 'Вход…' })).toBeDisabled()
    release()
    await waitFor(() => expect(location()).toHaveTextContent('/overview'))
    expect(fetch.callsTo('POST', '/api/v1/auth/login')).toHaveLength(1)
  })

  it.each(['//evil.example/phish', 'https://evil.example'])(
    'чужой адрес в state.from (%s) игнорируется — открытого редиректа нет',
    async (from) => {
      let signedIn = false
      const user = userEvent.setup()
      renderApp(
        { pathname: '/login', state: { from } },
        {
          me: null,
          routes: {
            'GET /api/v1/me': () => (signedIn ? reply(makeMe()) : errorReply(401, 'unauthorized', '')),
            'GET /api/v1/organizations/demo/capabilities': reply(makeCaps(['production.read'])),
            'POST /api/v1/auth/login': () => {
              signedIn = true
              return reply({ ok: true })
            },
          },
        },
      )
      await signIn(user)
      await waitFor(() => expect(location()).toHaveTextContent('/overview'))
    },
  )
})

describe('Landing: стартовый экран по роли (таблица ролей ТЗ)', () => {
  it.each([
    ['мастер', ['master'], ['decisions.confirm', 'production.read'], '/events?status=pending'],
    ['руководитель', ['manager'], ['production.read'], '/overview'],
    ['технолог аналитик', ['analyst'], ['production.read', 'scenarios.read'], '/machines'],
    ['оператор', ['operator'], ['production.read'], '/machines'],
    ['наладчик', ['maintenance'], ['production.read'], '/events'],
    ['ОТК', ['quality'], ['production.read'], '/shifts'],
    ['администратор', ['admin'], ['org.members.read'], '/settings/members'],
    ['неизвестная роль с правом на источники', ['custom'], ['sources.metadata.read'], '/sources'],
  ])('%s → %s', async (_who, roles, permissions, target) => {
    renderApp('/', { caps: makeCaps(permissions, { roles }) })
    await waitFor(() => expect(location()).toHaveTextContent(target))
  })

  it('без ролей — пустое состояние «Нет доступных разделов»', async () => {
    renderApp('/', { caps: makeCaps([]) })
    expect(await screen.findByRole('heading', { name: 'Нет доступных разделов' })).toBeInTheDocument()
    expect(location()).toHaveTextContent('/')
  })

  it('без организации — «Нет организации», capabilities не запрашиваются', async () => {
    const { fetch } = renderApp('/', { me: makeMe({ organizations: [] }) })
    expect(await screen.findByRole('heading', { name: 'Нет организации' })).toBeInTheDocument()
    expect(fetch.calls.filter((c) => c.path.endsWith('/capabilities'))).toHaveLength(0)
  })
})

describe('неизвестный адрес', () => {
  it('«Страница не найдена» внутри оболочки', async () => {
    renderApp('/no-such-page')
    expect(await screen.findByRole('heading', { name: 'Страница не найдена' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: 'Основная навигация' })).toBeInTheDocument()
  })
})
