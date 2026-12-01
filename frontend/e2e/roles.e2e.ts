/**
 * Роли и области (ADR-0007, spec/docs/roles_and_permissions.md, приёмка R01, R02, R04, R05, R08).
 *
 * Меню и стартовый экран зависят от разрешений `/capabilities`, но это только отображение: доступ
 * к данным решает сервер. Поэтому для прямых ссылок вне области проверяется именно ответ интерфейса
 * на 404 сервера — одинаковый для объекта вне области и для объекта чужой организации.
 */
import {
  apiLogin,
  createInvitedUser,
  expect,
  NOT_FOUND_TEXT,
  ORG,
  ORG_B,
  SOURCE,
  test,
  type Username,
} from './fixtures'

/**
 * Стартовый экран и пункты меню каждой демо-учётки. Стартовый экран — по роли из таблицы ролей ТЗ
 * (`spec/docs/roles_and_permissions.md`, `app/landing.ts`): мастер — очередь на проверке, руководитель
 * — обзор, оператор и технолог — свои станки, наладчик — события, ОТК и наблюдатель — смены, администратор —
 * участники. «Помощь» — у всех: справку читает каждый участник.
 */
const ROLES: { user: Username; roles: string; landing: RegExp; menu: string[] }[] = [
  {
    user: 'sergey',
    roles: 'Владелец · Мастер',
    landing: /\/events\/[0-9a-f-]{36}\?.*status=pending/,
    menu: [
      'Станки',
      'Обзор',
      'Смены',
      'События',
      'Аналитика',
      'Прогноз',
      'Сценарии',
      'Источники',
      'Настройки',
      'Помощь',
    ],
  },
  {
    user: 'anna',
    roles: 'Руководитель',
    landing: /\/overview$/,
    menu: ['Станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Прогноз', 'Сценарии', 'Источники', 'Помощь'],
  },
  {
    user: 'dmitry',
    roles: 'Оператор',
    landing: /\/machines$/,
    menu: ['Мои станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Источники', 'Помощь'],
  },
  {
    user: 'irina',
    roles: 'Технолог аналитик',
    landing: /\/machines$/,
    menu: ['Мои станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Прогноз', 'Сценарии', 'Источники', 'Помощь'],
  },
  {
    user: 'alexey',
    roles: 'Администратор',
    landing: /\/settings\/members$/,
    menu: ['Источники', 'Настройки', 'Помощь'],
  },
  {
    user: 'maintenance',
    roles: 'Наладчик',
    landing: /\/events(\/[0-9a-f-]{36})?(\?.*)?$/,
    menu: ['Станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Источники', 'Помощь'],
  },
  {
    user: 'quality',
    roles: 'ОТК',
    landing: /\/shifts$/,
    menu: ['Станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Источники', 'Помощь'],
  },
  {
    user: 'viewer',
    roles: 'Наблюдатель',
    landing: /\/shifts$/,
    menu: ['Станки', 'Обзор', 'Смены', 'События', 'Аналитика', 'Прогноз', 'Сценарии', 'Источники', 'Помощь'],
  },
]

test.describe('Стартовый экран и меню по роли (ADR-0007)', () => {
  for (const r of ROLES) {
    test(`${r.user} (${r.roles}): свой стартовый экран и пункты меню`, async ({ page, loginAs, shell }) => {
      await loginAs(r.user)
      await page.goto('/')
      await expect(page).toHaveURL(r.landing)
      await expect(page.getByTitle('Ваши роли в организации')).toHaveText(r.roles)
      await expect.poll(() => shell.menuLinks()).toEqual(r.menu)
    })
  }

  test('технолог переходит из повторения к исходной смене и итогу для учёта', async ({ page, loginAs }) => {
    await loginAs('irina')
    await page.goto('/')
    const findings = page.getByRole('region', { name: 'Что повторяется' })
    await expect(findings).toContainText('6–7-м часу смены: 63% всех минут, в 5 из 5 смен')
    await findings.getByRole('link', { name: /^Смена S08,/ }).click()
    await expect(page.getByRole('heading', { name: 'Смена S08 · TPA-02' })).toBeVisible()
    await expect(page.locator('.kpi').filter({ hasText: 'Выполнение задания' })).toContainText('99,9%')
    await page.getByRole('link', { name: 'К итогу для учёта' }).click()
    const accounting = page.getByRole('region', { name: 'Итог для учёта' })
    await expect(accounting).toContainText('3 649 шт')
    await expect(accounting).toContainText('3 650 шт')
    await expect(accounting).toContainText('Обмен с 1С не подключён')
  })

  test('оператор видит только свои станки и открывает их остановки', async ({ page, loginAs }) => {
    await loginAs('dmitry')
    await page.goto('/')
    const machines = page.getByRole('group', { name: 'Выбор станка' })
    await expect(machines.getByRole('button')).toHaveCount(1)
    await expect(machines.getByRole('button', { name: 'TPA-01' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('link', { name: /Разобрать остановки/ }).click()
    await expect(page.getByRole('heading', { name: /Разбор остановок.*TPA-01/ })).toBeVisible()
  })

  test('пояснение доступно на рабочем экране и в истории станка, при отключённой модели можно перейти к смене', async ({
    page,
    loginAs,
  }) => {
    await loginAs('irina')
    await page.goto('/')
    // без ключа модели кнопка заранее отключена с подписью, а ручной путь к последней смене остаётся
    const advice = page.getByRole('region', { name: 'Пояснение ИИ по TPA-02' })
    await expect(advice.getByRole('button', { name: /ИИ/ })).toBeDisabled()
    await expect(advice).toContainText('ИИ не подключён на этом стенде')
    await page.getByRole('link', { name: 'История TPA-02' }).click()
    await expect(page.getByRole('heading', { name: 'Станок TPA-02' })).toBeVisible()
    await advice.getByRole('link', { name: 'Открыть смену S10' }).click()
    await expect(page.getByRole('heading', { name: 'Смена S10 · TPA-02' })).toBeVisible()
  })

  test('администратор без производственной роли не видит смены (R05)', async ({ page, loginAs, apiAs }) => {
    await loginAs('alexey')
    const owner = await apiAs('sergey')
    const s01 = await owner.shiftId('S01')
    await page.goto(`/shifts/${s01}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByText('1 368')).toHaveCount(0)
  })
})

test.describe('Объект вне области — «не найден или недоступен» (R02)', () => {
  test('оператор TPA-01: смена и остановка TPA-02 по прямой ссылке, список без TPA-02', async ({
    page,
    loginAs,
    apiAs,
  }) => {
    const owner = await apiAs('sergey')
    const foreignShift = await owner.shiftId('S02') // TPA-02
    const [foreignEvent] = await owner.events(foreignShift)
    const ownShift = await owner.shiftId('S01') // TPA-01

    await loginAs('dmitry')
    await page.goto(`/shifts/${foreignShift}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toHaveText(NOT_FOUND_TEXT)

    await page.goto(`/events/${foreignEvent.id}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toHaveText(NOT_FOUND_TEXT)

    // своя смена открывается (R01)
    await page.goto(`/shifts/${ownShift}?source=${SOURCE}`)
    await expect(page.getByRole('heading', { level: 1, name: /^Смена .+ · / })).toBeVisible()

    // в списке смен только свой станок: TPA-02 не просачивается и через список
    await page.goto(`/shifts?source=${SOURCE}`)
    await expect(page.getByRole('cell', { name: 'TPA-01' }).first()).toBeVisible()
    await expect(page.getByRole('cell', { name: 'TPA-02' })).toHaveCount(0)
  })

  test('мастер, ограниченный TPA-01: чужой станок недоступен, свой — доступен (R02, R04)', async ({
    page,
    loginAs,
  }) => {
    // в seed нет мастера на один станок — заводим его приглашением владельца, как в интерфейсе 17
    const owner = await loginAs('sergey')
    const foreignShift = await owner.shiftId('S02') // TPA-02
    const ownShift = await owner.shiftId('S01') // TPA-01
    const master = await createInvitedUser(
      owner,
      page.context().request,
      [{ role: 'master', scope_type: 'machine', scope_ids: ['TPA-01'] }],
      'master-tpa01',
    )
    await page.context().clearCookies()
    await apiLogin(page.request, master.username, master.password)

    await page.goto(`/shifts/${foreignShift}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toHaveText(NOT_FOUND_TEXT)

    await page.goto(`/shifts/${ownShift}?source=${SOURCE}`)
    await expect(page.getByRole('heading', { level: 1, name: /^Смена .+ · / })).toBeVisible()
  })
})

test.describe('Чужая организация (R08)', () => {
  test('смена и остановка компании B по прямой ссылке дают тот же ответ, что и вне области', async ({
    page,
    loginAs,
    apiAs,
  }) => {
    const b = await apiAs('bob')
    const bShift = await b.shiftId('S01')
    const [bEvent] = await b.events(bShift)

    await loginAs('sergey')
    await page.goto(`/shifts/${bShift}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toHaveText(NOT_FOUND_TEXT)
    await page.goto(`/events/${bEvent.id}?source=${SOURCE}`)
    await expect(page.getByRole('alert')).toHaveText(NOT_FOUND_TEXT)

    // и напрямую в API: адрес чужой организации — 404, как несуществующий
    const direct = await page.request.get(`/api/v1/organizations/${ORG_B}/shifts/${bShift}/analysis`)
    expect(direct.status()).toBe(404)
  })

  test('подмена сохранённой организации в браузере не открывает чужую компанию', async ({ page, loginAs }) => {
    await loginAs('anna')
    await page.goto('/')
    await expect(page).toHaveURL(/\/overview$/)
    // выбранная организация запоминается в localStorage — подставляем туда чужую
    await page.evaluate((slug) => localStorage.setItem('raduga.org', slug), ORG_B)
    const urls: string[] = []
    page.on('request', (r) => urls.push(r.url()))
    await page.reload()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // пользователь не состоит в B — интерфейс остаётся в своей организации и не обращается к чужой
    expect(urls.some((u) => u.includes(`/organizations/${ORG}/`))).toBe(true)
    expect(urls.some((u) => u.includes(`/organizations/${ORG_B}/`))).toBe(false)
  })
})
