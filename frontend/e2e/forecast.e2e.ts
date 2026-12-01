/** Сравнение прогноза станков и чтение неполной смены в обычном и узком окне. */
import { expect, test } from './fixtures'

test('при недоступных сценариях технарь всё ещё видит прогноз своего станка', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.route('**/api/v1/organizations/*/forecasts', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'unavailable', message: 'История прогонов временно недоступна.' } },
    }),
  )
  await page.goto('/forecasts?source=training-01')
  await expect(page.getByRole('article', { name: 'Прогноз TPA-01' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('История прогонов временно недоступна.')
})

test('прогноз сравнивает станки и поясняет неполную смену на узком экране', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto('/forecasts?source=training-01')
  await page.getByText('Подробный прогноз по сменам').click()
  await page.getByRole('button', { name: 'TPA-02', exact: true }).click()
  const chart = page.getByRole('region', { name: 'Выпуск по сменам TPA-02' })
  await chart.getByRole('button', { name: /S10/ }).hover()
  await expect(chart).toContainText('Только учтённая часть выпуска')
  await page.setViewportSize({ width: 390, height: 844 })
  await chart.getByRole('button', { name: /Прогноз/ }).click()
  await expect(chart).toContainText('Ожидаемый выпуск')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
