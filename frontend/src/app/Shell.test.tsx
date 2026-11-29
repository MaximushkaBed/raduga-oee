/**
 * Оболочка экранов: меню по `/capabilities` (только отображение, ADR-0007), неактивный раздел «скоро»
 * (AGENTS.md: заглушку не выдаём за работающую функцию), роли в шапке, меню профиля и выход.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { Shell } from './Shell'
import { makeCaps, makeMe, renderWithApp } from '../test/test-utils'

const roles = (...items: [string, string, string, string[]][]) =>
  items.map(([role, role_title, scope_type, scope_ids]) => ({ role, role_title, scope_type, scope_ids }))

function renderShell({
  permissions = ['production.read', 'scenarios.read', 'sources.metadata.read', 'org.members.read'],
  me = makeMe(),
  route = '/overview',
} = {}) {
  const user = userEvent.setup()
  const view = renderWithApp(
    <Shell crumbs={['Пластмассы', 'Смена S01']}>
      <p>Содержимое экрана</p>
    </Shell>,
    { me, caps: makeCaps(permissions), route },
  )
  return { user, ...view }
}

/** Дождаться загрузки сессии: меню строится по разрешениям. */
const ready = () => screen.findAllByRole('link')

const mainNav = () => screen.getByRole('navigation', { name: 'Основная навигация' })
const bottomNav = () => screen.getByRole('navigation', { name: 'Служебные разделы' })
const linkNames = (nav: HTMLElement) =>
  within(nav)
    .queryAllByRole('link')
    .map((l) => l.textContent)

describe('Shell: меню по разрешениям', () => {
  it('со всеми разрешениями — все разделы', async () => {
    renderShell()
    await ready()
    expect(linkNames(mainNav())).toEqual(['Обзор', 'Смены', 'События', 'Прогноз', 'Сценарии'])
    expect(linkNames(bottomNav())).toEqual(['Источники', 'Настройки'])
  })

  it('только чтение производства — нет прогноза, сценариев, источников и настроек', async () => {
    renderShell({ permissions: ['production.read'] })
    await ready()
    expect(linkNames(mainNav())).toEqual(['Обзор', 'Смены', 'События'])
    expect(linkNames(bottomNav())).toEqual([])
  })

  it('технический администратор — только источники', async () => {
    renderShell({ permissions: ['sources.metadata.read'] })
    await ready()
    expect(linkNames(mainNav())).toEqual([])
    expect(linkNames(bottomNav())).toEqual(['Источники'])
  })

  it('недоделанный раздел «Помощь» виден, но неактивен и помечен «скоро» — это не ссылка', async () => {
    renderShell()
    await ready()
    const help = within(bottomNav()).getByText('Помощь').parentElement!
    expect(help).toHaveAttribute('aria-disabled', 'true')
    expect(help).toHaveTextContent('скоро')
    expect(help.tagName).not.toBe('A')
    expect(within(bottomNav()).queryByRole('link', { name: /Помощь/ })).not.toBeInTheDocument()
  })

  it.each(['/shifts/s1', '/shifts/s1/cycles'])('%s — одна смена, подсвечены «Смены», а не «Обзор»', async (route) => {
    renderShell({ route })
    await ready()
    expect(within(mainNav()).getByRole('link', { name: 'Смены' })).toHaveClass('active')
    expect(within(mainNav()).getByRole('link', { name: 'Обзор' })).not.toHaveClass('active')
  })

  it('на списке смен подсвечены «Смены»', async () => {
    renderShell({ route: '/shifts' })
    await ready()
    expect(within(mainNav()).getByRole('link', { name: 'Смены' })).toHaveClass('active')
    expect(within(mainNav()).getByRole('link', { name: 'Обзор' })).not.toHaveClass('active')
  })
})

describe('Shell: шапка', () => {
  it('хлебные крошки «Радуга / …» и содержимое экрана', async () => {
    renderShell()
    await ready()
    expect(screen.getByText('Содержимое экрана')).toBeInTheDocument()
    expect(document.querySelector('.crumbs')).toHaveTextContent('Радуга/Пластмассы/Смена S01')
  })

  it('роли текущей организации — каждая один раз, даже на нескольких областях', async () => {
    const me = makeMe({
      organizations: [
        {
          slug: 'demo',
          title: 'ТОО «Радуга»',
          assignments: roles(
            ['master', 'Мастер', 'machine', ['TPA-01']],
            ['master', 'Мастер', 'machine', ['TPA-02']],
            ['viewer', 'Наблюдатель', 'organization', []],
          ),
        },
      ],
    })
    renderShell({ me })
    expect(await screen.findByTitle('Ваши роли в организации')).toHaveTextContent('Мастер · Наблюдатель')
  })

  it('без назначений плашки ролей нет', async () => {
    renderShell({ me: makeMe({ organizations: [{ slug: 'demo', title: 'ТОО «Радуга»', assignments: [] }] }) })
    await ready()
    expect(screen.queryByTitle('Ваши роли в организации')).not.toBeInTheDocument()
  })

  it('аватар — инициалы; меню профиля показывает имя, организацию и области ролей', async () => {
    const me = makeMe({
      user: { username: 'ivan', display_name: 'Иван Петров' },
      organizations: [
        {
          slug: 'demo',
          title: 'ТОО «Радуга»',
          assignments: roles(
            ['master', 'Мастер', 'area', ['plastics']],
            ['operator', 'Оператор', 'machine', ['TPA-01', 'TPA-02']],
            ['viewer', 'Наблюдатель', 'organization', []],
          ),
        },
      ],
    })
    const { user } = renderShell({ me })
    // аватар — кнопка с инициалами; полное имя — в подсказке
    const avatar = await screen.findByTitle('Иван Петров')
    expect(avatar.tagName).toBe('BUTTON')
    expect(avatar).toHaveTextContent(/^ИП$/)
    expect(avatar).toHaveAttribute('aria-expanded', 'false')
    await user.click(avatar)
    expect(avatar).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu')
    expect(menu).toHaveTextContent('Иван Петров')
    expect(menu).toHaveTextContent('ТОО «Радуга»')
    expect(menu).toHaveTextContent('Мастер · участок plastics')
    expect(menu).toHaveTextContent('Оператор · станок TPA-01, TPA-02')
    expect(menu).toHaveTextContent('Наблюдатель · вся организация')
    await user.click(avatar)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('меню профиля закрывается по Escape и по клику вне него', async () => {
    const { user } = renderShell()
    const avatar = await screen.findByTitle('Руководитель Демо')
    await user.click(avatar)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await user.click(avatar)
    // клик внутри меню его не закрывает, клик по содержимому экрана — закрывает
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByRole('menu') })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.click(screen.getByText('Содержимое экрана'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('«Выйти» — POST logout и переход на вход', async () => {
    const { user, fetch } = renderShell()
    await user.click(await screen.findByTitle('Руководитель Демо'))
    await user.click(screen.getByRole('menuitem', { name: 'Выйти' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
    expect(fetch.callsTo('POST', '/api/v1/auth/logout')).toHaveLength(1)
  })

  it('выход срабатывает и без связи с сервером — локальная сессия всё равно сбрасывается', async () => {
    const user = userEvent.setup()
    renderWithApp(
      <Shell crumbs={[]}>
        <p>x</p>
      </Shell>,
      { routes: { 'POST /api/v1/auth/logout': { networkError: true } } },
    )
    await user.click(await screen.findByTitle('Руководитель Демо'))
    await user.click(screen.getByRole('menuitem', { name: 'Выйти' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
  })
})
