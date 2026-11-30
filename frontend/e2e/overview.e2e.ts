/**
 * Экран 01 «Обзор смены» и замедление цикла (экран 04) — боковой панелью и полным экраном — на смене S01 из ТЗ.
 *
 * Контрольные числа — приёмка D02, D03 (spec/docs/acceptance.md): 1 368 годных из задания 1 500,
 * брак 72, простой 50 мин, OEE 76 %. Числа считает только сервер (AGENTS.md), экран их показывает;
 * решения мастера в других тестах эти итоги не меняют (A04: простой и OEE инвариантны).
 */
import { expect, SOURCE, test } from './fixtures'

/** Тысячи в ru-RU разделяются неразрывным пробелом — сравниваем по любому пробелу. */
const n = (text: string) => new RegExp(text.replace(' ', '\\s'))

test('S09: структура потерь и таблица остановок доходят до правого поля окна', async ({ page, loginAs }) => {
  const api = await loginAs('sergey')
  const shift = await api.shiftId('S09')
  await page.goto(`/shifts/${shift}?source=${SOURCE}`)
  const losses = page
    .getByRole('complementary')
    .filter({ has: page.getByRole('heading', { name: 'Структура потерь' }) })
  const stops = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Интервал' }) })
  const profile = page.getByRole('button', { name: /Меню профиля/ })
  const rightEdge = (element: Element) => element.getBoundingClientRect().right

  for (const width of [1920, 390]) {
    await page.setViewportSize({ width, height: 900 })
    const right = await profile.evaluate(rightEdge)
    expect(await losses.evaluate(rightEdge)).toBeCloseTo(right, 0)
    expect(await stops.evaluate(rightEdge)).toBeCloseTo(right, 0)
  }
})

test.describe('Экран 01: обзор смены S01', () => {
  test('эпизод 2: значения и подписи помещаются в свои ячейки в панели и на полном экране', async ({
    page,
    loginAs,
  }) => {
    const api = await loginAs('anna')
    const s01 = await api.shiftId('S01')
    await page.goto(`/shifts/${s01}?source=${SOURCE}`)
    await page.getByRole('button', { name: /^Замедление 2:/ }).click()
    const panel = page.getByRole('dialog', { name: 'Замедление цикла · эпизод 2' })
    const stats = page.locator('.ep-stats')

    async function checkMetrics(width: number) {
      await page.setViewportSize({ width, height: 844 })
      await expect(stats.locator('b')).toHaveText(['40 с', '30 с', '60', '120 шт', '10 мин', '40 шт'])
      await page.evaluate(() => document.fonts.ready)
      const overflowing = await stats.locator('b, span').evaluateAll((nodes) =>
        nodes
          .filter((node) => {
            const cell = node.parentElement!.getBoundingClientRect()
            const range = document.createRange()
            range.selectNodeContents(node)
            return Array.from(range.getClientRects()).some(
              (rect) => rect.left < cell.left - 1 || rect.right > cell.right + 1,
            )
          })
          .map((node) => node.textContent),
      )
      expect(overflowing).toEqual([])
    }

    await expect(panel).toBeVisible()
    await checkMetrics(1366)
    await checkMetrics(390)
    await panel.getByRole('link', { name: /Открыть полностью/ }).click()
    await expect(panel).toHaveCount(0)
    await checkMetrics(390)
    await checkMetrics(1920)
  })

  test('лента открывает выбранную остановку и возвращает фокус после закрытия', async ({ page, loginAs }) => {
    const api = await loginAs('anna')
    const s01 = await api.shiftId('S01')
    await page.goto(`/shifts/${s01}?source=${SOURCE}`)
    const bar = page.getByRole('group', { name: 'Ход смены по состояниям' })
    const first = bar.getByRole('link', { name: /09:40–10:10/ })
    const dialog = page.getByRole('dialog', { name: 'Разбор остановки' })

    await expect(bar.getByRole('link')).toHaveCount(2)
    await first.click()
    await expect(dialog.getByRole('heading', { name: 'Остановка 09:40–10:10' })).toBeVisible()
    await expect(dialog.getByText('Зафиксировано падение давления в контуре')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(first).toBeFocused()

    await page.getByRole('tab', { name: 'Ход смены' }).click()
    const second = bar.getByRole('link', { name: /14:00–14:20/ })
    await second.focus()
    await second.press('Enter')
    await expect(dialog.getByRole('heading', { name: 'Остановка 14:00–14:20' })).toBeVisible()
    await page.goBack()
    await expect(dialog).toHaveCount(0)
    await expect(second).toBeFocused()
    await expect(page.getByRole('tab', { name: 'Ход смены' })).toHaveAttribute('aria-selected', 'true')
  })

  test('контрольные числа ТЗ: 1 368 годных, OEE 76 %, брак 72 шт, простой 50 мин (D02, D03)', async ({
    page,
    loginAs,
  }) => {
    const api = await loginAs('anna')
    const s01 = await api.shiftId('S01')
    await page.goto(`/shifts/${s01}?source=${SOURCE}`)
    await expect(page.getByRole('heading', { level: 1, name: /^Смена .+ · / })).toBeVisible()

    const kpi = (label: string | RegExp) => page.locator('.kpi').filter({ hasText: label })
    await expect(kpi('Годные изделия').locator('.kpi-value')).toHaveText(n('1 368'))
    await expect(kpi('Годные изделия')).toContainText('132') // недовыпуск к заданию 1 500
    await expect(kpi('OEE').locator('.kpi-value')).toHaveText('76%')
    await expect(kpi('Брак').locator('.kpi-value')).toHaveText('72 шт')
    await expect(kpi('Выполнение задания')).toContainText(n('1 500'))
    await expect(page.getByText(/50 мин простой/)).toBeVisible()

    // формула OEE раскрывается и показывает основания: A = 400/450, P = 0,9, Q = 0,95 (D03)
    const oee = page.getByRole('button', { name: /OEE/ })
    await expect(oee).toHaveAttribute('aria-expanded', 'false')
    await oee.click()
    await expect(oee).toHaveAttribute('aria-expanded', 'true')
    await expect(page.getByText(/400/).first()).toBeVisible()

    // две остановки смены (D01), каждая — ссылка на разбор 03
    await expect(page.getByRole('heading', { name: /Остановки/ })).toContainText('2')
  })

  test('клик по полосе эпизода замедления открывает его панелью, «Открыть полностью» — экран 04 (D09)', async ({
    page,
    loginAs,
  }) => {
    const api = await loginAs('anna')
    const s01 = await api.shiftId('S01')
    await page.goto(`/shifts/${s01}?source=${SOURCE}`)

    const band = page.getByRole('button', { name: /^Замедление 1:/ })
    await expect(band).toBeVisible()
    await band.click()

    const panel = page.getByRole('dialog', { name: 'Замедление цикла · эпизод 1' })
    await expect(panel).toBeVisible()
    await panel.getByRole('link', { name: /Открыть полностью/ }).click()
    await expect(page).toHaveURL(new RegExp(`/shifts/${s01}/cycles\\?.*episode=1`))
    await expect(page.getByRole('heading', { name: 'Замедление цикла' })).toBeVisible()
    // первый эпизод S01: 60 циклов по 40 с при идеальных 30 с, 10 мин потерь (D09)
    await expect(page.getByText(/40 с/).first()).toBeVisible()
    await expect(page.getByText(/60/).first()).toBeVisible()

    // «назад» возвращает в обзор с тем же выбранным эпизодом
    await page.goBack()
    await expect(page.getByRole('heading', { level: 1, name: /^Смена .+ · / })).toBeVisible()
  })
})

test('шапка смены при прокрутке остаётся над правой колонкой', async ({ page, loginAs }) => {
  const api = await loginAs('sergey')
  const shift = await api.shiftId('S09')
  await page.goto(`/shifts/${shift}?source=${SOURCE}`)
  await expect(page.getByRole('heading', { name: 'Смена S09 · TPA-01' })).toBeVisible()
  await page.evaluate(() => window.scrollTo(0, 650))
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  const header = page.locator('.topbar')
  const bounds = await header.evaluate((el) => {
    const { top, left, right } = el.getBoundingClientRect()
    return { top, left, right }
  })
  expect(bounds.top).toBe(0)
  expect(bounds.left).toBe(await page.locator('.sidebar').evaluate((el) => el.getBoundingClientRect().right))
  expect(bounds.right).toBe(await page.evaluate(() => document.documentElement.clientWidth))
  await header.getByRole('button', { name: /Меню профиля/ }).click()
  await expect(header.getByRole('menu')).toBeVisible()
})

test('руководитель скачивает сменный итог и может повторить загрузку после отказа API', async ({ page, loginAs }) => {
  const api = await loginAs('anna')
  const shift = await api.shiftId('S10')
  await page.goto(`/shifts/${shift}?source=${SOURCE}`)
  await expect(page.getByText('OEE за наблюдаемое время — 78,8% за 350 мин.')).toBeVisible()
  const button = page.getByRole('button', { name: 'Скачать XLSX' })
  await page.route(
    '**/accounting.xlsx',
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: 'unavailable', message: 'Сервис временно недоступен.' } },
      }),
    { times: 1 },
  )
  await button.click()
  await expect(page.getByRole('alert')).toContainText('Сервис временно недоступен.')
  const download = page.waitForEvent('download')
  await button.click()
  const file = await download
  expect(file.suggestedFilename()).toBe('Смена S10.xlsx')
  expect(await file.failure()).toBeNull()
})

test('руководитель сравнивает варианты S01 и видит ограничение для S10', async ({ page, loginAs }) => {
  const api = await loginAs('anna')
  const s01 = await api.shiftId('S01')
  await page.goto(`/shifts/${s01}?source=${SOURCE}`)
  await page.getByText('Сравнить варианты выполнения плана', { exact: true }).click()
  const second = page.getByRole('group', { name: 'Вариант 2' })
  await second.getByLabel('Вернуть подтверждённый простой, %').fill('0')
  await page.getByRole('button', { name: 'Рассчитать варианты' }).click()
  const good = page
    .getByRole('table', { name: 'Сценарная оценка выпуска' })
    .getByRole('row', { name: /Годные изделия/ })
  await expect(good.getByRole('cell')).toHaveText([/1\s368/, /1\s520/])
  await second.getByLabel('Сократить превышение цикла над нормативом, %').fill('0')
  await page.getByRole('button', { name: 'Рассчитать варианты' }).click()
  await expect(good.getByRole('cell')).toHaveText([/1\s368/, /1\s368/])
  const s10 = await api.shiftId('S10')
  await page.goto(`/shifts/${s10}?source=${SOURCE}`)
  await page.getByText('Сравнить варианты выполнения плана', { exact: true }).click()
  await expect(page.locator('.plan-options')).toContainText('есть интервалы без связи')
})
