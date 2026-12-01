/**
 * Раздел «Источники»: импорт CSV в два шага — предпросмотр, затем явное принятие (ADR-0003).
 *
 * - D05: повтор тех же строк не удваивает данные — в предпросмотре они дубликаты, принимать нечего.
 * - Дописывание новых строк в уже принятую смену отклоняется с адресом ошибки (`shift_already_imported`):
 *   иначе исказились бы её итоги. Обновлённая история загружается отдельным источником.
 *
 * Файлы берутся из учебного набора spec/data/participant; в базу ничего не принимается.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from './fixtures'

const S01 = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'spec', 'data', 'participant', 'basic', 'S01')
const csv = (name: string) => ({ name, mimeType: 'text/csv', buffer: readFileSync(join(S01, name)) })

/** Ячейки строки предпросмотра: тип, строк, новых, повторов, конфликтов. */
const counts = (page: Page, schema: string) =>
  page
    .locator('.preview')
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: schema, exact: true }) })
    .getByRole('cell')

test('смены открываются на данных кейса, явный выбор остаётся при обновлении страницы', async ({ page, loginAs }) => {
  await loginAs('anna')
  await page.goto('/shifts')
  const picker = page.getByRole('combobox', { name: 'Источник данных' })
  await expect(picker).toHaveValue('training-01')
  await expect(picker.locator('option:checked')).toHaveText('Данные кейса · S01–S10')
  await picker.selectOption('stream-01')
  await expect(page).toHaveURL(/source=stream-01/)
  await page.reload()
  await expect(picker).toHaveValue('stream-01')
})

test.describe('Источники: предпросмотр CSV', () => {
  test('повтор той же смены — только дубликаты, принять нечего (D05)', async ({ page, loginAs }) => {
    await loginAs('irina')
    await page.goto('/sources')
    // по умолчанию — источник импорта CSV (учебный набор), а не поток со станка
    await expect(page.getByLabel('Источник')).toHaveValue('training-01')
    const files = ['shifts.csv', 'states.csv', 'cycles.csv', 'messages.csv', 'notes.csv', 'quality.csv']
    await page.getByLabel('Выбрать CSV').setInputFiles(files.map(csv))
    await page.getByRole('button', { name: 'Проверить' }).click()

    const preview = page.locator('.preview')
    await expect(preview.getByRole('heading', { name: 'Предпросмотр пакета' })).toBeVisible()
    // строка cycles: 720 строк, 0 новых, 720 повторов, 0 конфликтов (D01, D05)
    await expect(counts(page, 'cycles')).toHaveText(['cycles', '720', '0', '720', '0'])
    await expect(preview.getByRole('button', { name: /Принять пакет \(0 новых записей\)/ })).toBeDisabled()
    await page.getByLabel('Выбрать CSV').setInputFiles(csv('notes.csv'))
    await expect(preview).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Проверить' })).toBeEnabled()
  })

  test('новая строка в уже принятой смене S01 отклоняется: shift_already_imported', async ({ page, loginAs }) => {
    await loginAs('irina')
    await page.goto('/sources')
    await expect(page.getByLabel('Источник')).toHaveValue('training-01')
    const original = readFileSync(join(S01, 'notes.csv'), 'utf-8').trimEnd()
    const extra = 'TPA-01,S01,S01-N9-E2E,2026-11-01T15:00:00+05:00,2026-11-01T15:05:00+05:00,Дописанная запись\n'
    await page.getByLabel('Выбрать CSV').setInputFiles({
      name: 'notes.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`${original}\n${extra}`, 'utf-8'),
    })
    await page.getByRole('button', { name: 'Проверить' }).click()

    const preview = page.locator('.preview')
    await expect(counts(page, 'notes')).toHaveText(['notes', '3', '1', '2', '0'])
    // ошибка с адресом: файл, строка, поле — и понятный текст
    const error = preview.locator('.alert-error')
    await expect(error).toContainText('notes.csv, строка 4, поле shift_id')
    await expect(error).toContainText('смена уже принята')
    await expect(preview.getByRole('button', { name: /Принять пакет/ })).toBeDisabled()
  })
})
