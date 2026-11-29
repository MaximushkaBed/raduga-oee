/**
 * Принятие приглашения `/invite/:token`: страница открывается без входа; вошедший принимает своей
 * учётной записью, новый сотрудник создаёт её и сразу входит. Ссылка одноразовая — после принятия
 * или отзыва lookup отвечает ошибкой, и страница должна сказать, что делать дальше, а не показать форму.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { dateTime } from '../shared/format'
import { renderApp } from '../test/render-app'
import {
  errorReply,
  makeCaps,
  makeMe,
  renderWithApp,
  reply,
  sequence,
  type MockReply,
  type MockRoutes,
} from '../test/test-utils'
import { InvitePage } from './InvitePage'

const LOOKUP = 'GET /api/v1/invitations/lookup?token=tok-1'
const ACCEPT = 'POST /api/v1/invitations/accept'
const ACCEPT_NEW = 'POST /api/v1/invitations/accept-new'

const lookup = (overrides = {}) =>
  reply({
    organization: 'ТОО «Радуга»',
    label: 'Оператор ночной смены',
    expires_at: '2026-12-05T09:00:00+05:00',
    assignments: [
      { role_title: 'Оператор', scope_text: 'TPA-01' },
      { role_title: 'Наблюдатель', scope_text: 'Вся компания' },
    ],
    ...overrides,
  })

const newcomer = makeMe({ user: { username: 'kim', display_name: 'Ирина Ким' } })

/**
 * Страница отдельно, с шаблоном маршрута: так переход после принятия виден в адресе, а не
 * уводит тест в чужие экраны. `me: null` — гость; `/me` можно переопределить в `routes`.
 */
function renderInvite({
  token = 'tok-1',
  me = null as ReturnType<typeof makeMe> | null,
  lookupReply = lookup() as MockReply,
  routes = {} as MockRoutes,
} = {}) {
  const user = userEvent.setup()
  const view = renderWithApp(<InvitePage />, {
    route: `/invite/${token}`,
    path: '/invite/:token',
    me,
    routes: { [`GET /api/v1/invitations/lookup?token=${encodeURIComponent(token)}`]: lookupReply, ...routes },
  })
  return { user, ...view }
}

const location = () => screen.getByTestId('location')

describe('InvitePage: что даёт приглашение', () => {
  it('организация, роли с областями и срок действия ссылки', async () => {
    renderInvite()
    expect(await screen.findByRole('heading', { name: 'Приглашение в «ТОО «Радуга»»' })).toBeInTheDocument()
    expect(screen.getByText('Оператор').closest('li')).toHaveTextContent('Оператор · TPA-01')
    expect(screen.getByText('Наблюдатель').closest('li')).toHaveTextContent('Наблюдатель · Вся компания')
    expect(screen.getByText(/Ссылка действует до/)).toHaveTextContent(
      `Ссылка действует до ${dateTime('2026-12-05T09:00:00+05:00')} и срабатывает один раз.`,
    )
  })

  it('пока приглашение проверяется — «Проверка приглашения…»', async () => {
    renderInvite({ lookupReply: { ...lookup(), delay: 30 } })
    expect(screen.getByText('Проверка приглашения…')).toBeInTheDocument()
    await screen.findByRole('heading', { name: /Приглашение в/ })
    expect(screen.queryByText('Проверка приглашения…')).not.toBeInTheDocument()
  })

  it('токен экранируется в запросе: символы ссылки не ломают query', async () => {
    const { fetch } = renderInvite({ token: 'a+b&c=d' })
    await screen.findByRole('heading', { name: /Приглашение в/ })
    expect(fetch.calls.find((c) => c.path === '/api/v1/invitations/lookup')?.search.get('token')).toBe('a+b&c=d')
  })

  it('недействительная ссылка: текст сервера и что делать дальше, без формы', async () => {
    renderInvite({
      lookupReply: errorReply(404, 'invitation_invalid', 'Приглашение не найдено, уже использовано или отозвано.'),
    })
    expect(await screen.findByRole('heading', { name: 'Приглашение недоступно' })).toBeInTheDocument()
    expect(screen.getByText('Приглашение не найдено, уже использовано или отозвано.')).toBeInTheDocument()
    expect(screen.getByText(/прислать новую ссылку/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('открывается без входа: через маршруты приложения гостя не уводит на /login', async () => {
    renderApp('/invite/tok-1', { me: null, routes: { [LOOKUP]: lookup() } })
    expect(await screen.findByRole('button', { name: 'Создать учётную запись и войти' })).toBeInTheDocument()
    expect(location()).toHaveTextContent('/invite/tok-1')
  })
})

describe('InvitePage: принятие вошедшим пользователем', () => {
  it('показывает, под кем вход, и принимает приглашение своей учётной записью', async () => {
    const { user, fetch } = renderInvite({
      me: makeMe(),
      routes: { [ACCEPT]: reply({ organization: 'demo' }) },
    })
    expect(await screen.findByText(/Вы вошли как/)).toHaveTextContent('Вы вошли как Руководитель Демо.')
    // формы новой учётной записи у вошедшего нет
    expect(screen.queryByLabelText(/Логин/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Принять приглашение' }))
    await waitFor(() => expect(location()).toHaveTextContent(/^\/$/))
    expect(fetch.callsTo('POST', '/api/v1/invitations/accept')[0].body).toEqual({ token: 'tok-1' })
    // сессия перечитана: в новой организации у пользователя другие роли и меню
    expect(fetch.callsTo('GET', '/api/v1/me')).toHaveLength(2)
  })

  it('отказ сервера — текст ошибки, пользователь остаётся на странице', async () => {
    const { user } = renderInvite({
      me: makeMe(),
      routes: { [ACCEPT]: errorReply(409, 'already_member', 'Вы уже состоите в этой организации.') },
    })
    await user.click(await screen.findByRole('button', { name: 'Принять приглашение' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Вы уже состоите в этой организации.')
    expect(location()).toHaveTextContent('/invite/tok-1')
    expect(screen.getByRole('button', { name: 'Принять приглашение' })).toBeEnabled()
  })

  it('пока запрос идёт, кнопка занята — двойной клик не принимает дважды', async () => {
    const { user, fetch } = renderInvite({
      me: makeMe(),
      routes: { [ACCEPT]: { ...errorReply(409, 'used', 'Ссылка уже использована.'), delay: 300 } },
    })
    const accept = await screen.findByRole('button', { name: 'Принять приглашение' })
    await user.click(accept)
    expect(accept).toBeDisabled()
    await user.click(accept)
    expect(await screen.findByRole('alert')).toHaveTextContent('Ссылка уже использована.')
    expect(fetch.callsTo('POST', '/api/v1/invitations/accept')).toHaveLength(1)
  })
})

describe('InvitePage: создание учётной записи', () => {
  async function fillForm(user: ReturnType<typeof userEvent.setup>, password = 'secret-123') {
    await user.type(await screen.findByLabelText('Имя и фамилия'), 'Ирина Ким')
    await user.type(screen.getByLabelText('Логин'), 'kim')
    await user.type(screen.getByLabelText('Пароль (не короче 8 символов)'), password)
  }

  it('форма отправляет токен и данные, затем вход и переход в приложение', async () => {
    const { user, fetch } = renderInvite({
      routes: {
        // до принятия гость (401), после — новая сессия по cookie, выставленной сервером
        'GET /api/v1/me': sequence(errorReply(401, 'unauthorized', 'Требуется вход.'), reply(newcomer)),
        'GET /api/v1/organizations/demo/capabilities': reply(makeCaps()),
        [ACCEPT_NEW]: reply({ username: 'kim' }),
      },
    })
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Создать учётную запись и войти' }))

    await waitFor(() => expect(location()).toHaveTextContent(/^\/$/))
    expect(fetch.callsTo('POST', '/api/v1/invitations/accept-new')[0].body).toEqual({
      token: 'tok-1',
      display_name: 'Ирина Ким',
      username: 'kim',
      password: 'secret-123',
    })
    expect(fetch.callsTo('GET', '/api/v1/organizations/demo/capabilities')).toHaveLength(1)
  })

  it('поля обязательны и ограничены, пароль — новый и не короче 8 символов', async () => {
    renderInvite()
    const name = await screen.findByLabelText('Имя и фамилия')
    const login = screen.getByLabelText('Логин')
    const password = screen.getByLabelText('Пароль (не короче 8 символов)')
    expect(name).toBeRequired()
    expect(name).toHaveAttribute('maxlength', '128')
    expect(login).toBeRequired()
    expect(login).toHaveAttribute('maxlength', '64')
    expect(password).toBeRequired()
    expect(password).toHaveAttribute('type', 'password')
    expect(password).toHaveAttribute('minlength', '8')
    expect(password).toHaveAttribute('autocomplete', 'new-password')
  })

  it('пустая форма не отправляется', async () => {
    const { user, fetch } = renderInvite()
    await user.click(await screen.findByRole('button', { name: 'Создать учётную запись и войти' }))
    expect(fetch.callsTo('POST', '/api/v1/invitations/accept-new')).toHaveLength(0)
  })

  it('логин занят — текст сервера, введённое не стирается', async () => {
    const { user } = renderInvite({
      routes: { [ACCEPT_NEW]: errorReply(409, 'username_taken', 'Такой логин уже занят.') },
    })
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Создать учётную запись и войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Такой логин уже занят.')
    expect(screen.getByLabelText('Логин')).toHaveValue('kim')
    expect(location()).toHaveTextContent('/invite/tok-1')
  })

  it('пока учётная запись создаётся — «Создание…» и кнопка занята', async () => {
    const { user } = renderInvite({
      routes: { [ACCEPT_NEW]: { ...errorReply(422, 'weak_password', 'Пароль слишком простой.'), delay: 100 } },
    })
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Создать учётную запись и войти' }))
    expect(screen.getByRole('button', { name: 'Создание…' })).toBeDisabled()
    expect(await screen.findByRole('alert')).toHaveTextContent('Пароль слишком простой.')
    expect(screen.getByRole('button', { name: 'Создать учётную запись и войти' })).toBeEnabled()
  })

  it('обрыв связи — «Нет связи с сервером.»', async () => {
    const { user } = renderInvite({ routes: { [ACCEPT_NEW]: { networkError: true } } })
    await fillForm(user)
    await user.click(screen.getByRole('button', { name: 'Создать учётную запись и войти' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Нет связи с сервером.')
  })

  it('«Войдите» ведёт на вход и запоминает ссылку приглашения, чтобы вернуться к ней', async () => {
    const { user } = renderInvite()
    await user.click(await screen.findByRole('link', { name: 'Войдите' }))
    expect(location()).toHaveTextContent('/login')
    expect(location()).toHaveAttribute('data-state', JSON.stringify({ from: '/invite/tok-1' }))
  })
})
