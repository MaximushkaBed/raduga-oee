/** Карточки учебных станков: отклонение от задания и переход к истории в том же источнике. */
import { expect, SOURCE, test } from './fixtures'

test('Прогноз выпуска сравнивается с планом на компьютере и телефоне', async ({ page, loginAs }, info) => {
  await loginAs('anna')
  await page.goto(`/forecasts?source=${SOURCE}`)
  const group = page.locator('.forecast-card-grid')
  const first = group.getByRole('article', { name: 'Прогноз TPA-01' })
  const second = group.getByRole('article', { name: 'Прогноз TPA-02' })
  await expect(first).toContainText('На 49 шт. ниже плана')
  await expect(second).toContainText('На 98 шт. выше плана')
  for (const width of [1440, 2133, 390, 320]) {
    await page.setViewportSize({ width, height: 900 })
    const bounds = await group.boundingBox()
    const a = await first.boundingBox()
    const b = await second.boundingBox()
    expect(a!.x).toBeCloseTo(bounds!.x, 0)
    expect(b!.x + b!.width).toBeCloseTo(bounds!.x + bounds!.width, 0)
    if (width >= 1440) expect(b!.y).toBeCloseTo(a!.y, 0)
    else expect(b!.y).toBeGreaterThan(a!.y + a!.height)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBeLessThanOrEqual(1)
    if (width === 1440 || width === 390)
      await info.attach(`forecast-${width}`, { body: await group.screenshot(), contentType: 'image/png' })
  }
  await second.getByRole('link', { name: 'История станка' }).click()
  await expect(page).toHaveURL(new RegExp(`/machines/TPA-02[?]source=${SOURCE}`))
})
