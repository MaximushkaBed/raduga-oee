/**
 * Экран 03 «Разбор остановки»: решение мастера и анализ ИИ.
 *
 * - A05: решение, автор, комментарий и версия сохраняются и видны после перезагрузки.
 * - A07 / ADR-0006: две вкладки на одной версии — вторая получает 409 и предложение обновить данные,
 *   первое решение не затёрто.
 * - A08: модель не настроена — честная ошибка, без выдуманного результата; ручное решение доступно.
 *
 * Каждый тест берёт остановку своей смены (S03, S05, S07 — все TPA-01), чтобы решения разных тестов
 * не пересекались и не меняли контрольные числа S01 в других файлах.
 */
import { expect, SOURCE, test, type Api } from './fixtures'

async function firstEventUrl(api: Api, shift: string) {
  const shiftId = await api.shiftId(shift)
  const [ev] = await api.events(shiftId)
  return `/events/${ev.id}?source=${SOURCE}&shift=${shiftId}&status=all`
}

test.describe('Экран 03: решение мастера', () => {
  test('решение сохраняется с автором и комментарием и видно после перезагрузки (A05)', async ({ page, loginAs }) => {
    const api = await loginAs('sergey')
    await page.goto(await firstEventUrl(api, 'S03'))

    const reasons = page.getByRole('radiogroup', { name: 'Категория причины' })
    await reasons.getByRole('radio', { name: 'Ожидание сырья' }).check()
    await page.getByLabel('Комментарий').fill('e2e: гранулу подвезли с опозданием')
    await page.getByRole('button', { name: 'Сохранить решение' }).click()

    await expect(page.getByRole('status').filter({ hasText: 'Решение сохранено' })).toBeVisible()
    const current = page.locator('.decision-current')
    await expect(current).toContainText('Ожидание сырья')
    await expect(current).toContainText('Сергей Волков')
    await expect(current).toContainText('версия 1')

    await page.reload()
    await expect(current).toContainText('Ожидание сырья')
    await expect(current).toContainText('версия 1')
    await expect(current).toContainText('«e2e: гранулу подвезли с опозданием»')
  })

  test('две вкладки на одной версии: вторая получает конфликт 409, первое решение не затёрто (A07, ADR-0006)', async ({
    page,
    context,
    loginAs,
  }) => {
    const api = await loginAs('sergey')
    const url = await firstEventUrl(api, 'S05')
    const second = await context.newPage()
    await page.goto(url)
    await second.goto(url)
    // обе вкладки видят событие без решения (версия 0)
    for (const p of [page, second]) await expect(p.getByText('(вердикт не сохранён)')).toBeVisible()

    await page.getByRole('radio', { name: 'Поломка' }).check()
    await page.getByRole('button', { name: 'Сохранить решение' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Решение сохранено' })).toBeVisible()

    const conflict = second.waitForResponse((r) => r.url().includes('/decision') && r.request().method() === 'PUT')
    await second.getByRole('radio', { name: 'Иное' }).check()
    await second.getByRole('button', { name: 'Сохранить решение' }).click()
    expect((await conflict).status()).toBe(409)

    const alert = second.getByRole('alert')
    await expect(alert).toBeVisible()
    await alert.getByRole('button', { name: 'Обновить данные' }).click()
    // после обновления вторая вкладка видит решение первой, а не своё
    await expect(second.getByText('(сохранена версия 1: Поломка)')).toBeVisible()

    await page.reload()
    await expect(page.locator('.decision-current')).toContainText('Поломка')
    await expect(page.locator('.decision-current')).toContainText('версия 1')
  })
})

test.describe('Экран 03: анализ ИИ без ключа модели', () => {
  test('честная ошибка «не настроено», без выдуманного результата; ручное решение доступно (A08)', async ({
    page,
    loginAs,
  }) => {
    const api = await loginAs('sergey')
    await page.goto(await firstEventUrl(api, 'S07'))

    await page.getByRole('button', { name: 'Запросить анализ ИИ' }).click()
    // анализ идёт в фоне (202), экран опрашивает событие (ADR-0014) и показывает итог
    await expect(page.getByText('Не удалось выполнить анализ')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/не настроено/)).toBeVisible()
    // предложения категории нет — ни одна причина не выбрана за мастера
    const reasons = page.getByRole('radiogroup', { name: 'Категория причины' })
    await expect(reasons.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Подтвердить' })).toHaveCount(0)
    // ручное решение по-прежнему доступно
    await expect(reasons).toBeVisible()
    await expect(page.getByRole('button', { name: 'Повторить анализ' })).toBeVisible()
  })
})
