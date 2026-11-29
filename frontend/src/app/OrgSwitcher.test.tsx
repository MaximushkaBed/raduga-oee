/**
 * Сессия и переключатель организаций. Правила:
 * - организация одна — выбирать не из чего, показывается название;
 * - при смене сначала загружаются разрешения новой организации, потом меняется org (одним рендером);
 * - выбор запоминается в localStorage, после смены — стартовый экран (адрес прежней дал бы 404);
 * - сохранённая организация, в которой пользователь больше не состоит, игнорируется.
 */
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { OrgSwitcher } from './OrgSwitcher'
import { ORG_STORAGE_KEY, useSession } from './session'
import { api, orgUrl } from '../shared/api'
import { errorReply, gated, makeCaps, makeMe, renderWithApp, reply } from '../test/test-utils'

const twoOrgs = makeMe({
  organizations: [
    {
      slug: 'demo',
      title: 'ТОО «Радуга»',
      assignments: [{ role: 'manager', role_title: 'Руководитель', scope_type: 'organization', scope_ids: [] }],
    },
    {
      slug: 'second',
      title: 'ТОО «Вторая»',
      assignments: [{ role: 'master', role_title: 'Мастер', scope_type: 'area', scope_ids: ['plastics'] }],
    },
  ],
})

const capsByOrg = {
  demo: makeCaps(['production.read'], { organization: { slug: 'demo', title: 'ТОО «Радуга»' }, roles: ['manager'] }),
  second: makeCaps(['decisions.confirm'], {
    organization: { slug: 'second', title: 'ТОО «Вторая»' },
    roles: ['master'],
  }),
}

/** Показывает состояние сессии и шлёт запрос к текущей организации — как это делают экраны. */
function SessionProbe() {
  const { org, membership, caps } = useSession()
  return (
    <div>
      <span data-testid="org">{org ?? 'нет'}</span>
      <span data-testid="roles">{membership?.assignments.map((a) => a.role_title).join(',')}</span>
      <span data-testid="caps-org">{caps?.organization.slug}</span>
      <button type="button" onClick={() => org && void api.get(orgUrl(org, '/shifts')).catch(() => undefined)}>
        Запросить смены
      </button>
    </div>
  )
}

function renderSwitcher(opts: Parameters<typeof renderWithApp>[1] = {}) {
  const user = userEvent.setup()
  const view = renderWithApp(
    <>
      <OrgSwitcher />
      <SessionProbe />
    </>,
    { me: twoOrgs, capsByOrg, route: '/shifts/shift-1', ...opts },
  )
  return { user, ...view }
}

const org = () => screen.getByTestId('org')

describe('OrgSwitcher', () => {
  it('одна организация — просто её название, без кнопки', async () => {
    renderWithApp(<OrgSwitcher />, { caps: makeCaps([], { organization: { slug: 'demo', title: 'ТОО «Радуга»' } }) })
    expect(await screen.findByText('ТОО «Радуга»')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('до загрузки сессии — нейтральная подпись «Производство»', () => {
    const me = gated({ status: 401 })
    renderWithApp(<OrgSwitcher />, { routes: { 'GET /api/v1/me': me.handler } })
    expect(screen.getByText('Производство')).toBeInTheDocument()
    me.release()
  })

  it('две организации — кнопка и список с отметкой текущей', async () => {
    const { user } = renderSwitcher()
    const btn = await screen.findByRole('button', { name: 'Организация: ТОО «Радуга». Сменить' })
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    await user.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    const items = screen.getAllByRole('menuitemradio')
    expect(items.map((i) => i.textContent)).toEqual(['ТОО «Радуга»', 'ТОО «Вторая»'])
    expect(items[0]).toHaveAttribute('aria-checked', 'true')
    expect(items[1]).toHaveAttribute('aria-checked', 'false')
  })

  it('смена: разрешения второй, затем org; запросы — с новым slug; выбор запомнен; переход на /', async () => {
    const { user, fetch } = renderSwitcher({
      routes: { 'GET /api/v1/organizations/second/shifts': reply({ data: [] }) },
    })
    await user.click(await screen.findByRole('button', { name: /Организация: ТОО «Радуга»/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'ТОО «Вторая»' }))

    await waitFor(() => expect(org()).toHaveTextContent('second'))
    expect(screen.getByTestId('caps-org')).toHaveTextContent('second')
    expect(screen.getByTestId('roles')).toHaveTextContent('Мастер')
    expect(fetch.callsTo('GET', '/api/v1/organizations/second/capabilities')).toHaveLength(1)
    expect(localStorage.getItem(ORG_STORAGE_KEY)).toBe('second')
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Запросить смены' }))
    await waitFor(() => expect(fetch.callsTo('GET', '/api/v1/organizations/second/shifts')).toHaveLength(1))
    expect(fetch.callsTo('GET', '/api/v1/organizations/demo/shifts')).toHaveLength(0)
  })

  it('пока разрешения новой организации грузятся, экраны работают со старой — без смеси меню и org', async () => {
    const caps = gated(reply(capsByOrg.second))
    const { user } = renderSwitcher({ routes: { 'GET /api/v1/organizations/second/capabilities': caps.handler } })
    await user.click(await screen.findByRole('button', { name: /Организация: ТОО «Радуга»/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'ТОО «Вторая»' }))
    expect(org()).toHaveTextContent('demo')
    expect(screen.getByTestId('caps-org')).toHaveTextContent('demo')
    caps.release()
    await waitFor(() => expect(org()).toHaveTextContent('second'))
    expect(screen.getByTestId('caps-org')).toHaveTextContent('second')
  })

  it('выбор текущей организации ничего не запрашивает и никуда не переводит', async () => {
    const { user, fetch } = renderSwitcher()
    await user.click(await screen.findByRole('button', { name: /Организация: ТОО «Радуга»/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'ТОО «Радуга»' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(fetch.callsTo('GET', '/api/v1/organizations/demo/capabilities')).toHaveLength(1)
    expect(screen.getByTestId('location')).toHaveTextContent('/shifts/shift-1')
  })

  it('ошибка при смене — role=alert, остаёмся в прежней организации и на прежнем адресе', async () => {
    const { user } = renderSwitcher({
      routes: { 'GET /api/v1/organizations/second/capabilities': errorReply(500, 'error', 'Сбой') },
    })
    await user.click(await screen.findByRole('button', { name: /Организация: ТОО «Радуга»/ }))
    await user.click(screen.getByRole('menuitemradio', { name: 'ТОО «Вторая»' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Не удалось открыть организацию. Попробуйте ещё раз.')
    expect(org()).toHaveTextContent('demo')
    expect(localStorage.getItem(ORG_STORAGE_KEY)).toBeNull()
    expect(screen.getByTestId('location')).toHaveTextContent('/shifts/shift-1')
  })

  it('список закрывается по Escape и по клику вне него', async () => {
    const { user } = renderSwitcher()
    const btn = await screen.findByRole('button', { name: /Организация: ТОО «Радуга»/ })
    await user.click(btn)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await user.click(btn)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    // клик внутри списка его не закрывает, клик снаружи — закрывает
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('menu') })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.click(screen.getByTestId('org'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})

describe('SessionProvider: выбор организации при входе', () => {
  it('сохранённая организация пользователя открывается сразу', async () => {
    localStorage.setItem(ORG_STORAGE_KEY, 'second')
    const { fetch } = renderSwitcher()
    await waitFor(() => expect(org()).toHaveTextContent('second'))
    expect(fetch.callsTo('GET', '/api/v1/organizations/demo/capabilities')).toHaveLength(0)
  })

  it('сохранённая организация, в которой пользователь больше не состоит, игнорируется', async () => {
    localStorage.setItem(ORG_STORAGE_KEY, 'foreign')
    const { fetch } = renderSwitcher()
    await waitFor(() => expect(org()).toHaveTextContent('demo'))
    expect(fetch.calls.some((c) => c.path.includes('/organizations/foreign'))).toBe(false)
  })

  it('ошибка /me (не 401) — сессии нет, ошибка видна в консоли', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    renderWithApp(<SessionProbe />, { routes: { 'GET /api/v1/me': errorReply(500, 'error', 'Сбой') } })
    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(org()).toHaveTextContent('нет')
  })

  it('401 — штатное «не вошёл», консоль не засоряется', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { fetch } = renderWithApp(<SessionProbe />, { me: null })
    await waitFor(() => expect(fetch.callsTo('GET', '/api/v1/me')).toHaveLength(1))
    await waitFor(() => expect(org()).toHaveTextContent('нет'))
    expect(spy).not.toHaveBeenCalled()
  })
})
