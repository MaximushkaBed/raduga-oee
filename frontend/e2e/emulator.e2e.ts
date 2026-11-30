/**
 * Эмулятор ТПА (README, «Эмулятор ТПА»; приёмка S01; ADR-0009, ADR-0014).
 *
 * Прогон воспроизводит смену S01 в отдельный источник `replay-NNN`. Экран прогона не получает
 * данные «сам по себе»: пока прогон идёт, он перечитывает `GET /runs/{id}` по SSE или запасным опросом (ADR-0014), поэтому
 * тест проверяет и рост числа событий без перезагрузки, и сами повторные запросы. В конце итог
 * прогона сверяется с исходной сменой: OEE 76 %, 1 368 годных, 2 остановки.
 */
import { expect, test, type Page } from './fixtures'

/** Адрес чтения прогона: `GET /runs/{id}` без вложенных ресурсов. */
const RUN_PATH = /\/runs\/[0-9a-f-]{36}$/

/** Открывает «Сценарии», выбирает скорость и запускает эмулятор на шаблоне S01. */
async function startReplay(page: Page, speed: string) {
  await page.goto('/scenarios')
  const launcher = page.locator('section', { has: page.getByRole('heading', { name: 'Эмулятор ТПА' }) })
  await expect(launcher.getByRole('combobox')).toContainText('S01')
  await launcher.getByRole('radio', { name: speed }).click()
  await expect(launcher.getByRole('radio', { name: speed })).toHaveAttribute('aria-checked', 'true')
  await launcher.getByRole('button', { name: 'Запустить эмулятор' }).click()
  await expect(page).toHaveURL(/\/scenarios\/runs\/[0-9a-f-]{36}$/)
  await expect(page.getByRole('heading', { name: 'Эмулятор TPA-01' })).toBeVisible()
}

test('прогон S01 на ×5000: живые обновления меняют экран, итог совпадает с исходной сменой (S01, ADR-0014)', async ({
  page,
  loginAs,
}) => {
  test.setTimeout(90_000)
  await loginAs('sergey')
  const polls: string[] = []
  page.on('request', (r) => {
    if (RUN_PATH.test(new URL(r.url()).pathname)) polls.push(r.url())
  })
  // ×5000 — восьмичасовая смена примерно за 6 с; обновления (запасной опрос — раз в 0,8 с) успевают показать её ход
  await startReplay(page, '×5000')

  // число поступивших событий растёт без перезагрузки страницы — это живые обновления
  const delivered = page.getByText(/событий [\d\s]+ из [\d\s]+/)
  const count = async () => Number((await delivered.innerText()).match(/событий ([\d\s]+) из/)![1].replace(/\s/g, ''))
  const first = await count()
  await expect.poll(count, { timeout: 15_000 }).toBeGreaterThan(first)

  await expect(page.locator('.run-status')).toContainText('Смена завершена', { timeout: 60_000 })
  expect(polls.length).toBeGreaterThan(2)

  const compare = page.locator('.compare')
  await expect(compare.getByRole('heading')).toContainText('совпадают')
  // ячейки строки сверки: показатель, прогон, исходная смена
  const row = (label: string) =>
    compare
      .getByRole('row')
      .filter({ has: page.getByRole('cell', { name: label, exact: true }) })
      .getByRole('cell')
  await expect(row('OEE')).toHaveText(['OEE', '76,0%', '76,0%'])
  await expect(row('Годные, шт')).toHaveText(['Годные, шт', /^1\s368$/, /^1\s368$/])
  await expect(row('Остановок')).toHaveText(['Остановок', '2', '2'])

  // после завершения обновления останавливаются: за 2 с не приходит ни одного нового запроса прогона
  const extra = await page
    .waitForRequest((r) => RUN_PATH.test(new URL(r.url()).pathname), { timeout: 2_000 })
    .then(
      () => true,
      () => false,
    )
  expect(extra).toBe(false)

  await page.getByRole('link', { name: 'разобрать в «Событиях»' }).click()
  await page
    .getByRole('button', { name: /Открыть в источнике/ })
    .first()
    .click()
  const original = page.getByRole('dialog', { name: 'Исходная запись' })
  await expect(original).toContainText(/Потоковая запись № \d+/)
  await expect(original).toContainText('Принято сервером')
  await expect(original).toContainText('Доступно с')
})

// Команда владельца ждёт текущий шаг виртуальных часов и меняет скорость под блокировкой прогона.
test('команда идущему прогону применяется с первого нажатия: ×600 → ×5000 (ADR-0009)', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await startReplay(page, '×600')
  await expect(page.locator('.run-status')).toContainText('Идёт')
  await page.getByRole('radio', { name: '×5000' }).click()
  await expect(page.getByRole('radio', { name: '×5000' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.emu-controls .alert-error')).toHaveCount(0)
})
