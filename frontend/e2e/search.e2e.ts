/** Поисковая ссылка открывает выдачу выбранного станка и конкретную опубликованную версию сценария. */
import { expect, test } from './fixtures'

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
