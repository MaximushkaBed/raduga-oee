/**
 * Экран 15 «Учебный разбор S01» целиком на настоящем сервере: старт из справки, четыре шага,
 * решение в личной копии и выход (docs/architecture/demo-s01.md). Оператор в рабочей организации
 * причину не подтверждает, а в учебной копии — может: копия даёт свои роли и не трогает рабочие данные.
 */
import { expect, test } from './fixtures'

test('тур S01: от справки до результата и обратно', async ({ page, loginAs }) => {
  await loginAs('dmitry')
  await page.goto('/help')
  await page.getByRole('button', { name: 'Начать: Разбор смены S01' }).click()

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

test('тур S10: исходная строка, возобновление и проверка области ОТК', async ({ page, loginAs }) => {
  await loginAs('dmitry')
  await page.goto('/help')
  const start = page.getByRole('button', { name: 'Начать: Когда не хватает данных' })
  await start.click()
  await expect(page.getByRole('heading', { name: 'Обзор неполной смены S10' })).toBeVisible()
  await expect(page.getByText('77,8%')).toBeVisible()
  await page.getByRole('button', { name: 'К интервалу без связи' }).click()
  await expect(page.getByText('S10-G', { exact: true })).toBeVisible()
  await expect(page.getByText('12:08–13:48 · 100 мин без связи')).toBeVisible()
  const stepUrl = page.url()
  await page.getByRole('button', { name: 'Выйти из демо' }).click()
  await start.click()
  await expect(page).toHaveURL(stepUrl)
  await page.getByRole('button', { name: 'К свидетельствам' }).click()
  await expect(page.getByText('Сработала защита гидронасоса')).toBeVisible()
  await expect(page.getByText(/В сменном журнале указано ожидание материала/)).toBeVisible()
  const side = page.getByRole('complementary', { name: 'Подсказка шага' })
  const finish = side.getByRole('button', { name: 'Завершить демонстрацию' })
  await expect(finish).toBeDisabled()
  await page.getByRole('radio', { name: 'Всю смену' }).check()
  await finish.click()
  await expect(page.getByRole('alert')).toContainText('Укажите, какую часть смены охватывает сводка ОТК')
  await page.getByRole('radio', { name: 'Только зарегистрированные циклы' }).check()
  await finish.click()
  await expect(side.getByRole('status')).toHaveText('Демонстрация пройдена.')
  await page.reload()
  await expect(side.getByRole('status')).toHaveText('Демонстрация пройдена.')
  await page.getByRole('button', { name: 'Пройти заново' }).click()
  await expect(page.getByRole('heading', { name: 'Обзор неполной смены S10' })).toBeVisible()
})
