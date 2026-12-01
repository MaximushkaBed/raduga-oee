/**
 * Сценарий на несколько дней: экран 05 → прогон (06) → выпущенный прогноз (07).
 *
 * - Без ключа модели ИИ не составляет условия: экран честно пишет об этом, условия ручные (A08, S11).
 * - Запуск публикует версию и создаёт прогон. Прогноз выпускается только после трёх полных смен
 *   истории (ADR-0011): до этого экран честно пишет «Прогноз ещё не выпущен», затем показывает
 *   прогноз на следующую смену, и из него открывается отчёт 07 с моментом выпуска и диапазоном.
 */
import { expect, test } from './fixtures'

test('05 → прогон → прогноз 07: ручные условия без модели, прогноз после трёх смен (S07, S11, ADR-0011)', async ({
  page,
  loginAs,
}) => {
  test.setTimeout(120_000)
  await loginAs('irina')
  await page.goto('/scenarios/new')
  await expect(page.getByRole('heading', { name: 'Новый сценарий' })).toBeVisible()

  await page.getByLabel('Название').fill('E2E: замедление к концу недели')
  await page.getByLabel('Оборудование').selectOption('TPA-01')
  await page.getByLabel('Длительность').selectOption('7')
  // базовые параметры наследуются из норматива станка, а не вводятся
  await expect(page.getByText(/Цикл 30 с · 2 гнезда · задание/)).toBeVisible()
  await page.getByRole('button', { name: /Сформировать сценарий/ }).click()

  // модель не настроена: честное предупреждение, условия помечены как ручные, а не «составлено с ИИ»
  await expect(page.getByText(/ИИ не сформировал условия/)).toBeVisible()
  await expect(page.getByText('Составлено с ИИ')).toHaveCount(0)
  await expect(page).toHaveURL(/\/scenarios\/new\?draft=/)
  await expect(page.getByText('✓ Условия проверены')).toBeVisible()

  await page.getByLabel('Фоновые остановки').selectOption('changeover')
  await page.getByRole('button', { name: /Запустить/ }).click()
  await expect(page).toHaveURL(/\/scenarios\/runs\/[0-9a-f-]{36}$/)
  await expect(page.getByRole('heading', { name: 'Симуляция 7 дн.' })).toBeVisible()
  await expect(page.getByText('Длительная переналадка', { exact: true })).toBeVisible()

  // прогон идёт на ×5000 (сутки ≈ 17 с); прогноз появляется сам, когда закроется третья полная смена.
  // Здесь проверяем автоматический выпуск прогноза при закрытии смены.
  await expect(page.getByText('Прогноз ещё не выпущен')).toBeVisible()
  await expect(page.getByText(/^На смену .* ожидается/)).toBeVisible({ timeout: 90_000 })
  await expect(page.getByText(/закрыто смен: [3-9]/)).toBeVisible()

  await page.getByRole('link', { name: /Отчёт прогона/ }).click()
  await expect(page).toHaveURL(/\/forecasts\/[0-9a-f-]{36}$/)
  await expect(page.getByRole('heading', { name: 'Прогноз', level: 1 })).toBeVisible()
  const kpi = (label: string) => page.locator('.kpi').filter({ hasText: label })
  await expect(kpi('Прогноз выпуска').locator('.kpi-value')).toHaveText(/\d+\s*шт/)
  await expect(kpi('Диапазон').locator('.kpi-value')).toHaveText(/\d.*–.*\d.*шт/)
  await expect(kpi('Прогноз выпущен')).toContainText('отсечка')
  const chart = page.getByRole('group', { name: /Значения по сменам/ })
  await chart.locator('rect[data-shift="D01"]').hover({ position: { x: 2, y: 4 } })
  await expect(chart.getByRole('tooltip')).toContainText('D01')
  await chart.focus()
  await chart.press('ArrowRight')
  await expect(chart.getByRole('tooltip')).toContainText('D02')
  await chart.press('Escape')
  await expect(chart.getByRole('tooltip')).toHaveCount(0)
})
