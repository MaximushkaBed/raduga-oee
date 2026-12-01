/** Руководитель проверяет коэффициент по сменам и открывает причину исключения в отчёте S10. */
import { expect, test } from './fixtures'

test('из матрицы доступны исходные смены, а для S10 видна причина пропуска', async ({ page, loginAs }) => {
  await loginAs('anna')
  await page.goto('/analytics?source=training-01')
  const matrix = page.getByRole('table', { name: 'Матрица корреляций показателей по сменам' })
  await matrix.getByRole('button', { name: /^OEE × Простой:/ }).click()
  const sample = page.getByRole('region', { name: 'Смены для выбранной пары' })
  await expect(sample.getByRole('cell', { name: '76,0%' }).first()).toBeVisible()
  await expect(sample.getByRole('table').getByRole('link', { name: 'S10' })).toHaveCount(0)
  await sample.getByText(/Исключённые смены/).click()
  await expect(sample.getByRole('listitem').filter({ hasText: 'S10' })).toContainText('без связи')
  await sample.getByRole('link', { name: 'S10' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Смена S10/)
  await expect(page).toHaveURL(/source=training-01/)
})

test('мастер открывает состав простоя TPA-02 и возвращается к тому же станку', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto('/analytics?source=training-01&machine=TPA-02')
  const unreviewed = page.locator('.dash-cause.origin-unreviewed .dash-cause-value b')
  const minutes = await unreviewed.innerText()
  await page.getByRole('link', { name: 'Разобрать остановки', exact: true }).click()
  await expect(page.getByRole('heading', { name: minutes + ' простоя без установленной причины' })).toBeVisible()
  const table = page.getByRole('table', { name: 'Остановки за период' })
  await expect(table).toContainText('S02')
  await expect(table).toContainText('S04')
  await expect(table).not.toContainText('TPA-01')
  await table.getByRole('link', { name: 'Открыть остановку' }).first().click()
  await expect(page.getByRole('heading', { level: 1 })).toContainText('TPA-02')
  const switcher = page.getByRole('combobox', { name: 'Смена для разбора' })
  const nextShift = switcher.getByRole('option', { name: /^S04 / })
  await switcher.selectOption((await nextShift.getAttribute('value')) ?? '')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('S04')
  await page.getByRole('link', { name: 'К списку остановок' }).click()
  await expect(table).toBeVisible()
  await page.getByRole('link', { name: 'К аналитике' }).click()
  await expect(page).toHaveURL(/machine=TPA-02/)
})

test('со списка смен мастер открывает историю станка и конкретную смену', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto('/shifts?source=training-01')
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'S01', exact: true }) })
  await row.getByRole('link', { name: 'История станка' }).click()
  await expect(
    page.getByRole('navigation', { name: 'Основная навигация' }).getByRole('link', { name: 'Станки' }),
  ).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Станок TPA-01' })).toBeVisible()
  await page.goBack()
  await row.getByRole('link', { name: 'S01', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Смена S01 · TPA-01' })).toBeVisible()
})
