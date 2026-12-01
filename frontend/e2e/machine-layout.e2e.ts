/** График прогноза и карточки аналитики при изменении ширины рабочей области. */
import { expect, SOURCE, test } from './fixtures'

for (const [route, section] of [
  ['/forecasts', 'Прогноз на следующую смену'],
  ['/analytics', 'Станки'],
] as const) {
  test(`Данные станков занимают ширину раздела ${route}`, async ({ page, loginAs }) => {
    await loginAs('anna')
    await page.goto(`${route}?source=${SOURCE}`)
    const region = page.getByRole('region', { name: section, exact: true })
    if (route === '/forecasts') await region.getByText('Подробный прогноз по сменам').click()
    const data = route === '/forecasts' ? region.locator('.outlook-readout') : region.getByRole('article')
    await expect(data.last()).toBeVisible()

    // Масштаб 90% при ширине 1920 физических пикселей даёт около 2133 CSS-пикселей.
    for (const width of [2133, 1366, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const right = await region.evaluate((el) => el.getBoundingClientRect().right)
      const dataRight = await data.last().evaluate((el) => el.getBoundingClientRect().right)
      // Внутреннее поле графика допустимо, пустая колонка справа — ошибка.
      expect(right - dataRight).toBeGreaterThanOrEqual(-1)
      expect(right - dataRight).toBeLessThan(32)
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(1)
    }
  })
}
