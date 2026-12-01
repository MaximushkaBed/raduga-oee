/** Проверка рабочих экранов мастера на узком экране с реальными названиями источников. */
import { expect, SOURCE, test } from './fixtures'

test.use({ viewport: { width: 375, height: 812 } })

test('мастер видит очередь дня перед схемой и открывает её', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto(`/overview?source=${SOURCE}&date=2026-11-01`)
  const queue = page.getByRole('link', { name: 'Открыть очередь' })
  const floor = page.getByRole('heading', { name: /Схема участка/ })
  await expect(queue).toBeVisible()
  await expect(floor).toBeVisible()
  expect((await queue.boundingBox())!.y).toBeLessThan((await floor.boundingBox())!.y)
  await queue.click()
  await expect(page).toHaveURL(/\/events.*date=2026-11-01/)
})

test('разделы и фильтры помещаются на телефоне, график сохраняет размер подписей', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto(`/shifts?source=${SOURCE}`)
  const menu = page.getByRole('button', { name: 'Разделы' })
  await expect(menu).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  await menu.click()
  const nav = page.getByRole('navigation', { name: 'Основная навигация' })
  await nav.getByRole('link', { name: 'Смены' }).focus()
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  await expect(nav).toBeHidden()
  for (const name of ['Источники', 'События', 'Аналитика']) {
    await menu.click()
    await page.locator('.sidebar').getByRole('link', { name, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    await expect(menu).toHaveAttribute('aria-expanded', 'false')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375)
  }
  const chart = page.getByRole('img', { name: /OEE и выполнение/ }).first()
  await expect
    .poll(() =>
      chart.evaluate((svg: SVGSVGElement) => Math.abs(svg.getBoundingClientRect().width - svg.viewBox.baseVal.width)),
    )
    .toBeLessThan(2)
})
