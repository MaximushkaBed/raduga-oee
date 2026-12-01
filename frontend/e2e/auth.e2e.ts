/**
 * Вход и выход (ADR-0007: личная учётная запись, сессия в httpOnly-cookie) и прямая ссылка
 * без сессии («Интерфейс и эксплуатация» в spec/docs/acceptance.md: «прямая ссылка после входа»).
 */
import { AppShell, expect, LoginScreen, test } from './fixtures'

test.describe('Вход и выход', () => {
  test('Руководитель видит производство, Админ управляет участниками, Мастер разбирает остановки', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByRole('button', { name: 'Мастер', exact: true })).toBeVisible()
    await expect(page.getByLabel('Логин')).toBeHidden()
    await page.getByRole('button', { name: 'Руководитель', exact: true }).click()
    await expect(page).toHaveURL(/\/overview$/)
    await expect(page.getByRole('heading', { name: 'Обзор производства за день' })).toBeVisible()
    await page.getByRole('link', { name: 'Смены', exact: true }).click()
    await expect(page.getByRole('link', { name: 'S01', exact: true })).toBeVisible()
    await page.getByRole('link', { name: 'Аналитика', exact: true }).click()
    await expect(page).toHaveURL(/\/analytics/)
    await expect(page.getByRole('link', { name: 'Настройки', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /Меню профиля/ }).click()
    await page.getByRole('button', { name: 'Админ', exact: true }).click()
    await expect(page).toHaveURL(/\/settings\/members$/)
    await expect(page.getByRole('link', { name: 'Аналитика', exact: true })).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Участники и доступ' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Пригласить участника/ })).toBeVisible()
    await page.getByRole('button', { name: /Меню профиля/ }).click()
    await page.getByRole('button', { name: 'Мастер', exact: true }).click()
    await expect(page).toHaveURL(/\/events\/[0-9a-f-]{36}\?.*status=pending/)
  })

  test('вход по логину и паролю, затем выход возвращает на экран входа (ADR-0007)', async ({ page }) => {
    const login = new LoginScreen(page)
    await login.goto()
    await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible()
    await login.login('anna')

    // руководитель попадает на сводку (макет 16), в шапке — его роль
    await expect(page).toHaveURL(/\/overview/)
    await expect(page.getByTitle('Ваши роли в организации')).toHaveText('Руководитель')

    const shell = new AppShell(page)
    await shell.logout()
    await expect(page).toHaveURL(/\/login$/)

    // сессия закрыта на сервере: защищённая страница снова требует входа
    await page.goto('/overview')
    await expect(page).toHaveURL(/\/login$/)
    expect((await page.request.get('/api/v1/me')).status()).toBe(401)
  })

  test('неверный пароль — понятная ошибка, без подсказки, что именно неверно', async ({ page }) => {
    const login = new LoginScreen(page)
    await login.goto()
    await login.login('anna', 'wrong-password-123')
    await expect(page.getByRole('alert')).toHaveText('Неверный логин или пароль.')
    await expect(page).toHaveURL(/\/login$/)

    // неизвестный логин даёт тот же текст: сервер не раскрывает, существует ли учётная запись
    await login.login('nobody-here', 'wrong-password-123')
    await expect(page.getByRole('alert')).toHaveText('Неверный логин или пароль.')
  })

  test('прямая ссылка без сессии → вход → возврат на ту же страницу', async ({ page }) => {
    const target = '/shifts?source=training-01'
    await page.goto(target)
    await expect(page).toHaveURL(/\/login$/)

    await new LoginScreen(page).login('irina')
    await expect(page).toHaveURL(target)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  })
})
