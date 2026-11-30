/**
 * Доступность главных экранов (ADR-0012: фокус с клавиатуры, подписи для экранных чтецов;
 * acceptance.md, «Интерфейс и эксплуатация»: keyboard focus).
 *
 * Проверяется, что по главным разделам можно пройти одной клавиатурой (Tab до пункта меню и Enter),
 * что у каждой кнопки есть доступное имя, а у графиков и полос эпизодов — подписи.
 */
import { expect, SOURCE, test, type Page } from './fixtures'

/** Нажимает Tab, пока фокус не окажется на ссылке меню с этим текстом; затем Enter. */
async function tabToNavLink(page: Page, label: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab')
    const focused = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null
      return el && el.closest('nav') && el.tagName === 'A' ? el.textContent?.trim() : null
    })
    if (focused === label) {
      await page.keyboard.press('Enter')
      return
    }
  }
  throw new Error(`Пункт меню «${label}» недостижим клавишей Tab`)
}

/** Кнопки без доступного имени (ни текста, ни aria-label/aria-labelledby, ни title). */
async function unnamedButtons(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('button, [role="button"]'))
      .filter((b) => !b.closest('[hidden]'))
      .filter(
        (b) =>
          !(b.textContent ?? '').trim() &&
          !b.getAttribute('aria-label') &&
          !b.getAttribute('aria-labelledby') &&
          !b.getAttribute('title'),
      )
      .map((b) => b.outerHTML.slice(0, 120)),
  )
}

test('главные разделы проходятся с клавиатуры, у кнопок есть подписи', async ({ page, loginAs }) => {
  await loginAs('sergey')
  await page.goto('/overview')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()

  const sections: [string, RegExp][] = [
    ['Смены', /\/shifts(\?|$)/],
    ['События', /\/events/],
    ['Сценарии', /\/scenarios$/],
    ['Источники', /\/sources$/],
    ['Настройки', /\/settings\/members$/],
    ['Обзор', /\/overview/],
  ]
  for (const [label, url] of sections) {
    await page.locator('body').focus()
    await tabToNavLink(page, label)
    await expect(page).toHaveURL(url)
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible()
    expect(await unnamedButtons(page), `кнопки без подписи в разделе «${label}»`).toEqual([])
  }
})

test('графики обзора смены подписаны, полоса эпизода — кнопка с подписью, открывается с клавиатуры', async ({
  page,
  loginAs,
}) => {
  const api = await loginAs('anna')
  const s01 = await api.shiftId('S01')
  await page.goto(`/shifts/${s01}?source=${SOURCE}`)
  await expect(page.getByRole('heading', { level: 1, name: /^Смена .+ · / })).toBeVisible()

  await expect(page.getByRole('img', { name: /идеальный цикл 30 с/ })).toBeVisible()
  await expect(page.getByRole('group', { name: 'Ход смены по состояниям' })).toBeVisible()
  await expect(page.getByRole('img', { name: /^Остановки \d+, замедления \d+, брак \d+ шт$/ })).toBeVisible()
  expect(await unnamedButtons(page)).toEqual([])

  // все четыре эпизода S01 — фокусируемые кнопки с интервалом в подписи
  const bands = page.getByRole('button', { name: /^Замедление \d: \d{2}:\d{2}/ })
  await expect(bands).toHaveCount(4)
  await bands.nth(1).focus()
  await page.keyboard.press('Enter')
  // эпизод открывается боковой панелью поверх обзора; Esc её закрывает
  await expect(page).toHaveURL(/panel=episode%3A2/)
  const panel = page.getByRole('dialog', { name: 'Замедление цикла · эпизод 2' })
  await expect(panel.getByRole('heading', { name: 'Замедление цикла', exact: true })).toBeVisible()
  expect(await unnamedButtons(page)).toEqual([])
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
})
