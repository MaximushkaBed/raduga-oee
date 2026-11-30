/**
 * Экран 17 «Участники и доступ»: приглашение сотрудника (ADR-0007; приёмка H07, R16).
 *
 * Почтовой интеграции нет, поэтому ссылка показывается один раз для копирования (H07). Ссылку открывает
 * другой человек — новый контекст браузера без сессии владельца. Он создаёт личную учётную запись,
 * входит с ролями из приглашения, а повторно та же ссылка уже не работает (R16).
 */
import { expect, test } from './fixtures'

test('приглашение: ссылка создаётся, открывается в новом контексте и принимается; повтор не работает (H07, R16)', async ({
  page,
  browser,
  loginAs,
}) => {
  await loginAs('sergey')
  await page.goto('/settings/members')
  await page.getByRole('button', { name: '+ Пригласить участника' }).click()

  const panel = page.getByRole('complementary', { name: 'Приглашение участника' })
  await panel.getByLabel('Кого приглашаете (для себя)').fill('e2e: оператор ночной смены')
  await panel.getByRole('button', { name: 'Создать ссылку-приглашение' }).click()
  await expect(panel.getByText('Приглашение создано.')).toBeVisible()
  // честно: письмо не отправлялось (H07)
  await expect(panel.getByText(/Письмо не отправлялось/)).toBeVisible()
  const link = await panel.getByLabel('Ссылка для сотрудника').inputValue()
  expect(link).toMatch(/\/invite\/[\w-]+$/)

  // уникальные имя и логин: тест не зависит от того, что уже есть в базе
  const username = `night-${Date.now().toString(36)}`
  const displayName = `Ночной Оператор ${username}`

  // сотрудник открывает ссылку в своём браузере
  const guest = await browser.newContext()
  try {
    const g = await guest.newPage()
    await g.goto(link)
    await expect(g.getByRole('heading', { name: 'Приглашение в «Радуга KDR»' })).toBeVisible()
    await expect(g.getByText('Оператор')).toBeVisible()

    await g.getByLabel('Имя и фамилия').fill(displayName)
    await g.getByLabel('Логин').fill(username)
    // тестовый пароль новой учётки во временной базе прогона
    await g.getByLabel(/Пароль/).fill(`e2e-${crypto.randomUUID()}`)
    await g.getByRole('button', { name: 'Создать учётную запись и войти' }).click()

    // После принятия приглашения оператор попадает на то же рабочее место, что и после обычного входа.
    await expect(g).toHaveURL(/\/machines$/)
    await expect(g.getByTitle('Ваши роли в организации')).toHaveText('Оператор')

    // использованная ссылка больше не работает (R16)
    await g.goto(link)
    await expect(g.getByRole('heading', { name: 'Приглашение недоступно' })).toBeVisible()
  } finally {
    await guest.close()
  }

  // владелец видит нового участника в списке
  await page.reload()
  await expect(page.getByRole('table').getByText(displayName, { exact: true })).toBeVisible()
})
