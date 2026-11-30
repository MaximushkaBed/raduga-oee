/**
 * Экран 15 «Учебный разбор S01» целиком на настоящем сервере: старт из справки, четыре шага,
 * решение в личной копии и выход (docs/architecture/demo-s01.md). Оператор в рабочей организации
 * причину не подтверждает, а в учебной копии — может: копия даёт свои роли и не трогает рабочие данные.
 */
import { expect, test } from './fixtures'

test('тур S01: от справки до результата и обратно', async ({ page, loginAs }) => {
  await loginAs('dmitry')
  await page.goto('/help')
  await page.getByRole('button', { name: 'Начать' }).click()

  await expect(page).toHaveURL(/\/demo\/sessions\/[^/]+\/steps\/1$/)
  const side = page.getByRole('complementary', { name: 'Подсказка шага' })
  await expect(page.getByRole('heading', { level: 1, name: 'Обзор смены S01' })).toBeVisible()
  await expect(page.getByText('76%')).toBeVisible()
  await side.getByRole('button', { name: 'К источникам' }).click()

  await expect(page.getByText('Зафиксировано падение давления в контуре')).toBeVisible()
  await side.getByRole('button', { name: 'К решению' }).click()

  const result = side.getByRole('button', { name: 'Показать результат' })
  await expect(result).toBeDisabled()
  await page.getByRole('radio', { name: 'Поломка' }).check()
  await page.getByRole('button', { name: 'Сохранить решение' }).click()
  await expect(result).toBeEnabled()
  await result.click()

  await expect(page.getByRole('heading', { level: 1, name: 'Результат' })).toBeVisible()
  // решение снимает остановку с проверки, но не меняет простой и OEE
  await expect(page.getByText('остановка ждёт мастера')).toBeVisible()
  await expect(page.getByText('76%')).toBeVisible()
  await side.getByRole('button', { name: 'Завершить демонстрацию' }).click()
  await expect(side.getByRole('status')).toHaveText('Демонстрация пройдена.')

  await side.getByRole('button', { name: 'Выйти из демо' }).click()
  await expect(page).toHaveURL(/\/help$/)
})
