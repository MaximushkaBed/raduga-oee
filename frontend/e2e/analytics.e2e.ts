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
