import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import type { Me } from '../shared/types'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, makeMe, reply, type MockRoutes } from '../test/test-utils'
import { DEMO_ORG_KEY } from './demoSession'

const DEMO_ORG = 'raduga-demo-roles'
const DEMO_TITLE = 'Радуга KDR · учебные роли'
const location = () => screen.getByTestId('location')
const hasRole = (body: unknown) => typeof (body as { role?: unknown } | null)?.role === 'string'

const demoMe = (role: 'master' | 'admin'): Me =>
  makeMe({
    user: { username: `demo-${role}`, display_name: role === 'master' ? 'Учебный мастер' : 'Учебный админ' },
    organizations: [
      {
        slug: DEMO_ORG,
        title: DEMO_TITLE,
        assignments:
          role === 'master'
            ? [{ role, role_title: 'Мастер', scope_type: 'area', scope_ids: ['plastics'] }]
            : [
                { role: 'admin', role_title: 'Администратор', scope_type: 'organization', scope_ids: [] },
                { role: 'manager', role_title: 'Руководитель', scope_type: 'organization', scope_ids: [] },
              ],
      },
    ],
  })

const demoCaps = (role: 'master' | 'admin') =>
  makeCaps(role === 'master' ? ['decisions.confirm', 'production.read'] : ['org.members.read', 'production.read'], {
    roles: role === 'master' ? ['master'] : ['admin', 'manager'],
    organization: { slug: DEMO_ORG, title: DEMO_TITLE },
  })

describe('учебный вход на экране входа', () => {
  it('режим выключен (404) — блока нет, обычная форма на месте', async () => {
    const { fetch } = renderApp('/login', {
      me: null,
      routes: { 'POST /api/v1/demo/session': errorReply(404, 'not_found', 'Маршрут не найден.') },
    })
    await screen.findByRole('heading', { name: 'Вход' })
    await waitFor(() => expect(fetch.callsTo('POST', '/api/v1/demo/session')).toHaveLength(1))
    expect(screen.queryByRole('region', { name: 'Учебный вход без пароля' })).toBeNull()
  })

  it('режим включён — «Мастер» открывает учебную сессию, перечитывает /me и ведёт на экран мастера', async () => {
    let me: Me | null = null
    const routes: MockRoutes = {
      'POST /api/v1/demo/session': (req) => {
        if (!hasRole(req.body)) return errorReply(422, 'validation_error', 'Укажите роль: master или admin.')
        me = demoMe('master')
        return reply({ ok: true, role: 'master', organization: DEMO_ORG })
      },
      'GET /api/v1/me': () => (me ? reply(me) : errorReply(401, 'unauthorized', 'Требуется вход.')),
      [`GET /api/v1/organizations/${DEMO_ORG}/capabilities`]: reply(demoCaps('master')),
    }
    const { fetch } = renderApp('/login', { me: null, routes })
    const user = userEvent.setup()
    const block = await screen.findByRole('region', { name: 'Учебный вход без пароля' })
    expect(block).toHaveTextContent('рабочие данные не затрагиваются')
    await user.click(screen.getByRole('button', { name: 'Мастер' }))
    await waitFor(() => expect(location()).toHaveTextContent('/events?status=pending'))
    expect(fetch.callsTo('POST', '/api/v1/demo/session').at(-1)?.body).toEqual({ role: 'master' })
    expect(localStorage.getItem(DEMO_ORG_KEY)).toBe(DEMO_ORG)
  })

  it('стенд не подготовлен (503) — понятная ошибка, а не молчание', async () => {
    const routes: MockRoutes = {
      'POST /api/v1/demo/session': (req) =>
        hasRole(req.body)
          ? errorReply(503, 'demo_not_ready', 'Учебные учётки не созданы.')
          : errorReply(422, 'validation_error', 'Укажите роль.'),
    }
    renderApp('/login', { me: null, routes })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Админ' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Учебный стенд ещё не подготовлен')
  })
})

describe('смена учебной роли в меню профиля', () => {
  it('только в учебной сессии: текущая роль нажата и недоступна, «Админ» переключает', async () => {
    localStorage.setItem(DEMO_ORG_KEY, DEMO_ORG)
    let me = demoMe('master')
    const routes: MockRoutes = {
      'GET /api/v1/me': () => reply(me),
      [`GET /api/v1/organizations/${DEMO_ORG}/capabilities`]: () =>
        reply(demoCaps(me.organizations[0].assignments[0].role as 'master' | 'admin')),
      'POST /api/v1/demo/session': () => {
        me = demoMe('admin')
        return reply({ ok: true, role: 'admin', organization: DEMO_ORG })
      },
    }
    renderApp('/no-such-page', { me, routes })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Меню профиля/ }))
    const master = screen.getByRole('button', { name: 'Мастер' })
    expect(master).toHaveAttribute('aria-pressed', 'true')
    expect(master).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Админ' }))
    await waitFor(() => expect(location()).toHaveTextContent('/overview'))
    expect(await screen.findByRole('link', { name: 'Смены' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Настройки' })).toBeVisible()
  })

  it('обычная (не учебная) сессия — переключателя в меню нет', async () => {
    renderApp('/no-such-page')
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /Меню профиля/ }))
    expect(screen.queryByRole('region', { name: 'Учебный вход без пароля' })).toBeNull()
  })
})
