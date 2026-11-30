import { expect, SOURCE, test } from './fixtures'

test('мастер передаёт остановку, наладчик принимает и закрывает ремонт, результат виден в истории станка', async ({
  page,
  loginAs,
}) => {
  const api = await loginAs('sergey')
  const shift = await api.shiftId('S08')
  const [event] = await api.events(shift)
  await page.goto(`/events/${event.id}?source=${SOURCE}&shift=${shift}&status=all`)
  await page.getByRole('radio', { name: 'Поломка' }).check()
  await page.getByRole('button', { name: 'Сохранить решение' }).click()
  await page.getByRole('button', { name: 'Передать ремонтной службе' }).click()
  await expect(page.getByText('Ожидает наладчика · решение №1')).toBeVisible()
  await loginAs('maintenance')
  await page.goto(`/events?source=${SOURCE}`)
  await page.getByRole('link', { name: /TPA-02 · S08/ }).click()
  await page.getByRole('button', { name: 'Принять в работу' }).click()
  await page.getByLabel('Результат ремонта').fill('Заменён датчик положения.')
  await page.getByRole('button', { name: 'Закрыть ремонт' }).click()
  await expect(page.getByText('Ремонт закрыт · решение №1')).toBeVisible()
  await page.goto(`/machines/TPA-02?source=${SOURCE}`)
  const history = page.getByRole('region', { name: 'История ремонтов' })
  await expect(history).toContainText('Заменён датчик положения.')
  await expect(history).toContainText('Учебный наладчик')
  await history.getByRole('link', { name: 'Открыть остановку' }).click()
  await expect(page).toHaveURL(new RegExp(event.id))
})
