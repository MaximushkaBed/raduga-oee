/**
 * Эмулятор ТПА (README, «Эмулятор ТПА»; приёмка S01; ADR-0009, ADR-0014).
 *
 * Прогон воспроизводит смену S01 в отдельный источник `replay-NNN`. Экран прогона не получает
 * данные «сам по себе»: он опрашивает `GET /runs/{id}`, пока прогон идёт (ADR-0014), поэтому
 * тест проверяет и рост числа событий без перезагрузки, и сами повторные запросы. В конце итог
 * прогона сверяется с исходной сменой: OEE 76 %, 1 368 годных, 2 остановки.
 */
import { expect, test, type Page } from './fixtures'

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

test('прогон S01 на ×5000: опрос обновляет экран, итог совпадает с исходной сменой (S01, ADR-0014)', async ({
  page,
  loginAs,
}) => {
  test.setTimeout(90_000)
  await loginAs('sergey')
  const polls: string[] = []
  page.on('request', (r) => {
    if (/\/runs\/[0-9a-f-]{36}$/.test(new URL(r.url()).pathname)) polls.push(r.url())
  })
  // ×5000 — восьмичасовая смена примерно за 6 с; опрос раз в 0,8 с успевает показать её ход
  await startReplay(page, '×5000')

  // число поступивших событий растёт без перезагрузки страницы — это работа опроса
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

  // после завершения опрос останавливается: новых запросов прогона нет
  const after = polls.length
  await page.waitForTimeout(2_000)
  expect(polls.length).toBe(after)
})

/**
 * ИЗВЕСТНЫЙ БАГ БЭКЕНДА (для Максима), поэтому `fixme`, а не `fail`: исход зависит от гонки,
 * и `test.fail` то проходил бы, то нет.
 *
 * Команда идущему прогону (`POST /runs/{id}/commands`: скорость, пауза, «до конца смены», «следующая
 * смена») делает свой `tick()` в одной транзакции со строкой `simulation_runs`, а фоновый движок
 * (`emulator.Engine`, тик каждые 0,25 с) в это время коммитит ту же строку. Оптимистическая
 * блокировка (`version_id_col`) отдаёт команде 409 `version_conflict`. Фронтенд повторяет команду
 * до 3 раз (`shared/retryOnConflict.ts`), но на ×600 команда всё равно часто проигрывает все попытки,
 * и пользователь видит «Прогон изменился. Повторите команду.».
 * Воспроизведение: запустить эмулятор на ×600 → сразу нажать ×5000 или «Пауза».
 * Правильный фикс — на сервере: команда должна брать блокировку строки прогона (или останавливать
 * тики движка для этого прогона на время команды) либо сама повторять транзакцию при конфликте.
 * После фикса снять `fixme` — тест должен стабильно проходить.
 */
test.fixme('команда идущему прогону применяется с первого нажатия: ×600 → ×5000 (ADR-0009)', async ({
  page,
  loginAs,
}) => {
  await loginAs('sergey')
  await startReplay(page, '×600')
  await expect(page.locator('.run-status')).toContainText('Идёт')
  await page.getByRole('radio', { name: '×5000' }).click()
  await expect(page.getByRole('radio', { name: '×5000' })).toHaveAttribute('aria-checked', 'true')
  await expect(page.locator('.emu-controls .alert-error')).toHaveCount(0)
})
