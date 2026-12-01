/** Поисковая ссылка открывает выдачу выбранного станка и конкретную опубликованную версию сценария. */
import { expect, test } from './fixtures'

test('поиск справки можно повторить, а из статьи вернуться к тем же результатам', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto('/help')
  await expect(page.getByRole('link', { name: /Как считается OEE/ })).toBeVisible()
  await page.route(
    /\/help\/articles\?.*q=csv/i,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: { code: 'unavailable', message: 'Поиск временно недоступен.' } },
      }),
    { times: 1 },
  )
  await page.getByRole('searchbox', { name: 'Поиск по справке' }).fill('csv')
  await expect(page.getByRole('alert')).toContainText('Поиск временно недоступен.')
  await expect(page.getByRole('link', { name: /Как считается OEE/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'Повторить' }).click()
  await page.getByRole('link', { name: /Загрузить CSV/ }).click()
  await page.getByRole('link', { name: /Все инструкции/ }).click()
  await expect(page.getByRole('searchbox', { name: 'Поиск по справке' })).toHaveValue('csv')
  await expect(page.getByRole('link', { name: /Загрузить CSV/ })).toBeVisible()
})

test('поисковые ссылки сохраняют станок и версию на экранах назначения', async ({ page, loginAs }) => {
  const api = await loginAs('sergey')
  const results = (q: string, kind: string) =>
    api.get<{ data: { items: { id: string; link: string }[] } }>(
      '/search?' + new URLSearchParams({ q, kind }).toString(),
    )
  const machines = await results('TPA-02', 'machine')
  await page.goto(machines.data.items[0].link)
  await expect(page.getByRole('row', { name: /S10/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /S01/ })).toHaveCount(0)

  for (const name of ['Поиск версии А', 'Поиск версии Б']) {
    const draft = await api.post<{ id: string }>('/scenario-drafts', { name, machine_id: 'TPA-01', duration_days: 2 })
    await api.post('/scenario-drafts/' + draft.id + '/publish')
  }
  const scenarios = await results('Поиск версии Б', 'scenario')
  await page.goto(scenarios.data.items[0].link)
  await expect(page.getByRole('row', { name: /Поиск версии Б/ })).toBeVisible()
  await expect(page.getByRole('row', { name: /Поиск версии А/ })).toHaveCount(0)
})
