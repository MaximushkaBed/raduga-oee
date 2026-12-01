/**
 * Экран 03 «Разбор остановки»: решение мастера и анализ ИИ.
 *
 * - A05: решение, автор, комментарий и версия сохраняются и видны после перезагрузки.
 * - A07 / ADR-0006: две вкладки на одной версии — вторая получает 409 и предложение обновить данные,
 *   первое решение не затёрто.
 * - A08: модель не настроена — честная ошибка, без выдуманного результата; ручное решение доступно.
 *
 * Каждый тест берёт остановку своей смены (S03, S05, S07 — все TPA-01), чтобы решения разных тестов
 * не пересекались и не меняли контрольные числа S01 в других файлах.
 */
import { expect, SOURCE, test, type Api } from './fixtures'

async function firstEventUrl(api: Api, shift: string) {
  const shiftId = await api.shiftId(shift)
  const [ev] = await api.events(shiftId)
  return `/events/${ev.id}?source=${SOURCE}&shift=${shiftId}&status=all`
}

test.describe('Экран 03: решение мастера', () => {
  test('из интервала 09:40 мастер видит перенос 30 минут и контрольные итоги прямо в панели (A04)', async ({
    page,
    loginAs,
  }) => {
    // У мастера B отдельная S01: исправление не затрагивает учебную смену других сценариев.
    const api = await loginAs('bob')
    const shift = await api.shiftId('S01')
    const analysisRequests: string[] = []
    page.on('request', (request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/assessments')) {
        analysisRequests.push(request.url())
      }
    })
    await page.goto(`/shifts/${shift}?source=${SOURCE}`)
    const bar = page.getByRole('group', { name: 'Ход смены по состояниям' })
    await bar.getByRole('link', { name: /09:40–10:10/ }).click()
    const panel = page.getByRole('dialog', { name: 'Разбор остановки' })
    const timeline = panel.getByRole('img', { name: 'Ход смены по состояниям' })
    await expect(timeline.getByText('08:00', { exact: true })).toBeVisible()
    await expect(timeline.getByText('16:00', { exact: true })).toBeVisible()
    await expect(timeline.locator('.st-stop')).toHaveCount(2)
    await expect(timeline.locator('rect.hl title')).toHaveText('Остановка 09:40–10:10')
    await expect(panel.getByText('S01-A0', { exact: true })).toBeVisible()
    await expect(panel.getByText('S01-N0', { exact: true })).toBeVisible()
    await expect(panel.getByText('Анализ ИИ ещё не выполнялся')).toBeVisible()

    const result = panel.getByRole('region', { name: 'Результат сохранения' })
    await panel.getByRole('radio', { name: 'Поломка' }).check()
    await panel.getByRole('button', { name: 'Сохранить решение' }).click()
    await expect(result).toContainText('На проверке → Поломка')
    await panel.getByRole('button', { name: 'Изменить решение' }).click()
    await panel.getByRole('radio', { name: 'Иное' }).check()
    await panel.getByRole('button', { name: 'Сохранить решение' }).click()
    await expect(result).toContainText('30 мин · Поломка → Иное')
    await expect(result).toBeFocused()
    await expect(result).toBeInViewport()
    await expect(result).toContainText('Общий простой50 мин')
    await expect(result).toContainText('OEE76%')
    expect(analysisRequests).toHaveLength(0)
    await expect(page).toHaveURL(new RegExp(`/shifts/${shift}\\?`))
  })

  test('решение сохраняется с автором и комментарием и видно после перезагрузки (A05)', async ({ page, loginAs }) => {
    const api = await loginAs('sergey')
    await page.goto(await firstEventUrl(api, 'S03'))

    const reasons = page.getByRole('radiogroup', { name: 'Категория причины' })
    await reasons.getByRole('radio', { name: 'Ожидание сырья' }).check()
    await page.getByLabel(/Что произошло/).fill('e2e: гранулу подвезли с опозданием')
    await page.getByRole('button', { name: 'Сохранить решение' }).click()

    await expect(page.getByRole('status').filter({ hasText: 'Решение сохранено' })).toBeVisible()
    const current = page.locator('.decision-current')
    await expect(current).toContainText('Ожидание сырья')
    await expect(current).toContainText('Сергей Волков')
    await expect(current).toContainText('версия 1')

    await page.reload()
    await expect(current).toContainText('Ожидание сырья')
    await expect(current).toContainText('версия 1')
    await expect(current).toContainText('«e2e: гранулу подвезли с опозданием»')
    await page.getByRole('button', { name: 'Изменить решение' }).click()
    const facts = page.getByLabel(/Что произошло/)
    await expect(facts).toHaveValue('e2e: гранулу подвезли с опозданием')
    await facts.fill('Материал доставили со склада, работу возобновили')
    await page.getByRole('button', { name: 'Сохранить решение' }).click()
    await expect(current).toContainText('версия 2')
    await page.getByText('История решений (2)').click()
    await expect(page.locator('.decision .history')).toContainText('гранулу подвезли с опозданием')
    await page.locator('.decision').getByRole('link', { name: 'К обзору смены' }).click()
    const summary = page.getByRole('region', { name: 'Итог для учёта' })
    await expect(summary).toContainText('случаев: 1')
    await summary.getByText('Записи мастера за смену (1)').click()
    await expect(summary).toContainText('Материал доставили со склада, работу возобновили')
    await page.goto('/machines/TPA-01?source=' + SOURCE)
    const causes = page.getByRole('region', { name: 'Подтверждённые причины остановок' })
    const material = causes.getByRole('row', { name: /Ожидание сырья/ })
    await expect(material.getByRole('cell').first()).toHaveText('1')
    await material.getByRole('link', { name: 'S03' }).click()
    await expect(summary.getByRole('heading', { name: 'Итог для учёта' })).toBeInViewport()
    await summary.getByText('Записи мастера за смену (1)').click()
    await summary.getByRole('link', { name: /Ожидание сырья/ }).click()
    await expect(current).toContainText('версия 2')

    // На S09 контроллер повторяет сигнал S03. Открываем прежнее решение из новой карточки.
    await page.goto(await firstEventUrl(api, 'S09'))
    const history = page
      .locator('details')
      .filter({ has: page.getByText('Похожие подтверждённые остановки', { exact: true }) })
    await history.locator('summary').click()
    await expect(history).toContainText('Материал доставили со склада, работу возобновили')
    await expect(history).toContainText('Нижний уровень в бункере')
    await history.getByRole('link', { name: /Смена S03/ }).click()
    await expect(current).toContainText('версия 2')
    await expect(current).toContainText('Материал доставили со склада, работу возобновили')
  })

  test('две вкладки на одной версии: вторая получает конфликт 409, первое решение не затёрто (A07, ADR-0006)', async ({
    page,
    context,
    loginAs,
  }) => {
    const api = await loginAs('sergey')
    const url = await firstEventUrl(api, 'S05')
    const second = await context.newPage()
    await page.goto(url)
    await second.goto(url)
    // обе вкладки видят событие без решения (версия 0)
    for (const p of [page, second]) await expect(p.getByText('(вердикт не сохранён)')).toBeVisible()

    await page.getByRole('radio', { name: 'Поломка' }).check()
    await page.getByRole('button', { name: 'Сохранить решение' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Решение сохранено' })).toBeVisible()

    const conflict = second.waitForResponse((r) => r.url().includes('/decision') && r.request().method() === 'PUT')
    await second.getByRole('radio', { name: 'Иное' }).check()
    await second.getByRole('button', { name: 'Сохранить решение' }).click()
    expect((await conflict).status()).toBe(409)

    const alert = second.getByRole('alert')
    await expect(alert).toBeVisible()
    await alert.getByRole('button', { name: 'Обновить данные' }).click()
    // после обновления вторая вкладка видит решение первой, а не своё
    await expect(second.getByText('(сохранена версия 1: Поломка)')).toBeVisible()

    await page.reload()
    await expect(page.locator('.decision-current')).toContainText('Поломка')
    await expect(page.locator('.decision-current')).toContainText('версия 1')
  })
})

test.describe('Экран 03: анализ ИИ без ключа модели', () => {
  test('честная ошибка «не настроено», без выдуманного результата; ручное решение доступно (A08)', async ({
    page,
    loginAs,
  }) => {
    const api = await loginAs('sergey')
    await page.goto(await firstEventUrl(api, 'S07'))

    await page.getByRole('button', { name: 'Запросить анализ ИИ' }).click()
    // анализ идёт в фоне (202), экран опрашивает событие (ADR-0014) и показывает итог
    await expect(page.getByText('Не удалось выполнить анализ')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByText(/не настроено/)).toBeVisible()
    // предложения категории нет — ни одна причина не выбрана за мастера
    const reasons = page.getByRole('radiogroup', { name: 'Категория причины' })
    await expect(reasons.getByRole('radio', { checked: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Подтвердить' })).toHaveCount(0)
    // ручное решение по-прежнему доступно
    await expect(reasons).toBeVisible()
    await expect(page.getByRole('button', { name: 'Повторить анализ' })).toBeVisible()
  })
})

test('правка свидетельств требует прочитать новые записи и сохраняет черновик мастера', async ({
  page,
  loginAs,
  apiAs,
}) => {
  const master = await loginAs('sergey')
  const operator = await apiAs('dmitry')
  const shift = await master.shiftId('S09')
  const events = await master.events(shift)
  const event = events[events.length - 1]
  const stop = await master.get<{ start: string; end: string }>(`/events/${event.id}`)
  await page.goto(`/events/${event.id}?source=${SOURCE}&shift=${shift}&status=all`)
  await page.getByRole('radio', { name: 'Поломка' }).check()
  const comment = page.getByLabel(/Что произошло/)
  await comment.fill('Осмотр выполнен')
  const save = page.getByRole('button', { name: 'Сохранить решение' })
  // Изменение фиксируется после чтения карточки и до получения команды сервером.
  await page.route(
    `**/events/${event.id}/decision`,
    async (route) => {
      await operator.post('/notes', {
        shift_id: shift,
        start: stop.start,
        end: stop.end,
        comment: 'Новая запись оператора S09',
      })
      await route.continue()
    },
    { times: 1 },
  )
  await save.click()
  await page.getByRole('button', { name: 'Обновить данные' }).click()
  await expect(page.getByText('Новая запись оператора S09', { exact: true })).toBeVisible()
  await expect(save).toBeDisabled()
  await expect(comment).toHaveValue('Осмотр выполнен')
  await page.getByRole('button', { name: 'Проверил обновлённые записи' }).click()
  await save.click()
  await expect(page.locator('.decision-current')).toContainText('Осмотр выполнен')
})

test('открытая пустая очередь потока показывает первую закрытую остановку', async ({ page, loginAs }) => {
  const api = await loginAs('sergey')
  const source = 'stream-01'
  const external = crypto.randomUUID()
  const machine = { machine_id: 'TPA-02', shift_id: external }
  const start = '2026-11-10T08:00:00+05:00'
  const path = `/streams/${source}/events`
  await api.post(path, {
    events: [
      {
        type: 'shift',
        row: {
          ...machine,
          start,
          end: '2026-11-10T16:00:00+05:00',
          product: 'Крышка',
          planned_seconds: '28800',
          target_good: '3600',
          ideal_cycle_s: '24',
          active_cavities: '4',
        },
      },
      { type: 'state_change', row: { ...machine, record_id: 'stop', start, state: 'STOP' } },
    ],
  })
  const shift = await api.shiftId(external, source)
  await page.goto(`/events?source=${source}&shift=${shift}`)
  await expect(page.getByRole('heading', { name: 'Событий нет' })).toBeVisible()
  await api.post(path, {
    events: [{ type: 'state_end', row: { ...machine, record_id: 'stop', end: '2026-11-10T08:10:00+05:00' } }],
  })
  const [stop] = await api.events(shift, source)
  await expect(page).toHaveURL((url) => url.pathname === `/events/${stop.id}`)
  await expect(page.getByRole('heading', { name: 'Остановка 08:00–08:10' })).toBeVisible()
})
