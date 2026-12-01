/**
 * Экран 05 «Новый сценарий»: форма → черновик (ИИ составляет условия) → проверка сервером → запуск.
 * Проверяем, что уходит в запросах, когда кнопки доступны и как экран переживает ошибки сервера.
 * Страница рендерится целиком через `App`, как в браузере: маршрут, сессия, разрешения.
 */
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockReply, type MockRoutes } from '../test/test-utils'
import { makeBaseline, makeDraft, withEffects } from '../test/data/scenarios'
import { DEFAULT_DESCRIPTION } from './scenario-new/draft'
import type { Draft } from '../shared/types'

const ORG = '/api/v1/organizations/demo'
const caps = makeCaps(['scenarios.read', 'scenarios.create', 'runs.control_own'])
/** Норматив TPA-02 из приёмки D14: 24 с, 4 гнезда — не 30 с и 2 гнезда TPA-01. */
const baseline02 = makeBaseline({ machine_id: 'TPA-02', ideal_cycle_s: 24, active_cavities: 4, target_good: 2000 })

function setup(route = '/scenarios/new', routes: MockRoutes = {}) {
  const user = userEvent.setup()
  const r = renderApp(route, {
    caps,
    routes: {
      [`GET ${ORG}/machines/TPA-01/baseline`]: reply(makeBaseline()),
      [`GET ${ORG}/machines/TPA-02/baseline`]: reply(baseline02),
      ...routes,
    },
  })
  return { user, ...r }
}

/** Открывает черновик по адресу `?draft=`, как после перезагрузки страницы. */
async function openDraft(d: Draft, routes: MockRoutes = {}) {
  const r = setup(`/scenarios/new?draft=${d.id}`, { [`GET ${ORG}/scenario-drafts/${d.id}`]: reply(d), ...routes })
  // ByText, а не ByRole: поиск по ролям пересчитывает доступные имена всего DOM на каждой попытке
  // и на холодном старте не успевает за секунду ожидания
  await screen.findByText(d.spec.name, { selector: 'h2' })
  // редактор при монтировании переносит поля из черновика эффектом; на холодном старте эффект может
  // выполниться позже первого ввода теста и затереть его — дожидаемся эффектов явно
  await act(async () => {})
  return r
}

/**
 * Ответ, который приходит только по команде теста: так состояние «запрос идёт» проверяется без гонки
 * с таймером задержки на загруженной машине.
 */
function gate(r: MockReply) {
  let open!: () => void
  const promise = new Promise<MockReply>((resolve) => (open = () => resolve(r)))
  return { handler: () => promise, open }
}

const launchButton = () => screen.getByRole('button', { name: /Запустить|Запуск…/ })
const rejectInput = () => screen.getByRole('spinbutton', { name: /Доля брака/ })

async function setNumber(user: ReturnType<typeof userEvent.setup>, input: HTMLElement, value: string) {
  await user.clear(input)
  await user.type(input, value)
}

describe('ScenarioNewPage: форма «Основные параметры»', () => {
  it('значения по умолчанию из макета и норматив первого станка', async () => {
    const { fetch } = setup()
    expect(await screen.findByRole('heading', { name: 'Новый сценарий', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Название' })).toHaveValue('Постепенное замедление')
    expect(screen.getByRole('combobox', { name: 'Оборудование' })).toHaveValue('TPA-01')
    expect(screen.getByRole('combobox', { name: 'Длительность' })).toHaveDisplayValue('21 день')
    expect(screen.getByDisplayValue(DEFAULT_DESCRIPTION)).toBeInTheDocument()
    // станки — только те, где у пользователя есть scenarios.create
    const machines = within(screen.getByRole('combobox', { name: 'Оборудование' })).getAllByRole('option')
    expect(machines.map((o) => o.textContent)).toEqual(['TPA-01', 'TPA-02'])

    expect(await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')).toBeInTheDocument()
    expect(screen.getByText(/норматива станка TPA-01 \(смена S01, Крышка 38 мм\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '▶ Сформировать сценарий' })).toBeEnabled()
    expect(fetch.callsTo('GET', `${ORG}/machines/TPA-01/baseline`)).toHaveLength(1)
    expect(screen.getByRole('link', { name: 'Отмена' })).toHaveAttribute('href', '/scenarios')
  })

  it('переход с экрана 11 предзаполняет станок, название и описание; норматив — выбранного станка', async () => {
    const { fetch } = setup('/scenarios/new?machine=TPA-02&name=Без%20замедлений&description=Как%20смена%20S01')
    expect(await screen.findByText('Цикл 24 с · 4 гнезда · задание 2000 шт')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Название' })).toHaveValue('Без замедлений')
    expect(screen.getByRole('combobox', { name: 'Оборудование' })).toHaveValue('TPA-02')
    expect(screen.getByDisplayValue('Как смена S01')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Пример сценария' })).toHaveDisplayValue('Своё описание')
    expect(fetch.callsTo('GET', `${ORG}/machines/TPA-01/baseline`)).toHaveLength(0)
  })

  it('пример подставляет редактируемое описание и сохраняет выбранные станок и длительность', async () => {
    const { user } = setup('/scenarios/new?machine=TPA-02')
    await screen.findByText('Цикл 24 с · 4 гнезда · задание 2000 шт')
    const examples = screen.getByRole('combobox', { name: 'Пример сценария' })
    await user.selectOptions(screen.getByRole('combobox', { name: 'Длительность' }), '7')
    await user.selectOptions(examples, 'Длительная переналадка')
    const description = screen.getByRole('textbox', { name: 'Что моделируем?' })
    expect(screen.getByDisplayValue(/меняют пресс-форму/)).toBe(description)
    expect(screen.getByRole('textbox', { name: 'Название' })).toHaveValue('Длительная переналадка')
    await user.type(description, ' Доля брака 2%.')
    expect(examples).toHaveDisplayValue('Своё описание')
    expect(screen.getByDisplayValue(/Доля брака 2%\./)).toBe(description)
    expect(screen.getByRole('combobox', { name: 'Оборудование' })).toHaveValue('TPA-02')
    expect(screen.getByRole('combobox', { name: 'Длительность' })).toHaveValue('7')
  })

  it('у станка нет смен — норматива нет, формировать нельзя', async () => {
    setup('/scenarios/new', {
      [`GET ${ORG}/machines/TPA-01/baseline`]: reply(
        makeBaseline({ ideal_cycle_s: null, active_cavities: null, target_good: null, from_shift: null }),
      ),
    })
    expect(await screen.findByText('У станка нет норматива — сначала импортируйте его смены.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '▶ Сформировать сценарий' })).toBeDisabled()
  })

  it('при смене станка не показывает норматив прежнего, пока грузится новый (D14)', async () => {
    const b02 = gate(reply(baseline02))
    const { user } = setup('/scenarios/new', { [`GET ${ORG}/machines/TPA-02/baseline`]: b02.handler })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Оборудование' }), 'TPA-02')
    expect(screen.queryByText(/Цикл 30 с/)).not.toBeInTheDocument()
    expect(screen.getByText('Загрузка…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '▶ Сформировать сценарий' })).toBeDisabled()
    b02.open()
    expect(await screen.findByText('Цикл 24 с · 4 гнезда · задание 2000 шт')).toBeInTheDocument()
  })

  it('норматив станка недоступен (404) — не подставляет норматив прежнего станка', async () => {
    const { user } = setup('/scenarios/new', {
      [`GET ${ORG}/machines/TPA-02/baseline`]: errorReply(404, 'not_found', 'Станок не найден.'),
    })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Оборудование' }), 'TPA-02')
    expect(await screen.findByText('У станка нет норматива — сначала импортируйте его смены.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '▶ Сформировать сценарий' })).toBeDisabled()
  })

  it('«Сформировать»: создаёт черновик с введёнными значениями, просит ИИ составить условия, id — в адрес', async () => {
    const created = makeDraft({ id: 'dr-9', effects_origin: 'manual', ai_explanation: null })
    const generated = makeDraft({ id: 'dr-9', spec: { ...makeDraft().spec, name: 'Перебои сырья' } })
    const { user, fetch } = setup('/scenarios/new', {
      [`POST ${ORG}/scenario-drafts`]: reply(created, 201),
      [`POST ${ORG}/scenario-drafts/dr-9/generate`]: reply(generated),
      [`GET ${ORG}/scenario-drafts/dr-9`]: reply(generated),
    })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    const name = screen.getByRole('textbox', { name: 'Название' })
    await user.clear(name)
    await user.type(name, 'Перебои сырья')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Оборудование' }), 'TPA-02')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Длительность' }), '14 дней')
    const desc = screen.getByDisplayValue(DEFAULT_DESCRIPTION)
    await user.clear(desc)
    await user.type(desc, 'Сырьё задерживается по понедельникам')
    await screen.findByText('Цикл 24 с · 4 гнезда · задание 2000 шт')
    await user.click(screen.getByRole('button', { name: '▶ Сформировать сценарий' }))

    expect(await screen.findByRole('heading', { name: 'Перебои сырья', level: 2 })).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts`)[0].body).toEqual({
      name: 'Перебои сырья',
      machine_id: 'TPA-02',
      duration_days: 14,
      schedule: 'day',
      description: 'Сырьё задерживается по понедельникам',
    })
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-9/generate`)).toHaveLength(1)
    // id черновика в адресе: перезагрузка страницы откроет тот же сценарий (адрес роутер меняет переходом,
    // поэтому он может обновиться на рендер позже черновика)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/new?draft=dr-9'))
    expect(screen.getByText('Составлено с ИИ')).toBeInTheDocument()
    expect(screen.getByText(/цикл растёт к концу периода/)).toBeInTheDocument()
  })

  it('пока идёт формирование — кнопка заблокирована, повторное нажатие не создаёт второй черновик', async () => {
    const create = gate(reply(makeDraft(), 201))
    const { user, fetch } = setup('/scenarios/new', {
      [`POST ${ORG}/scenario-drafts`]: create.handler,
      [`POST ${ORG}/scenario-drafts/dr-1/generate`]: reply(makeDraft()),
      [`GET ${ORG}/scenario-drafts/dr-1`]: reply(makeDraft()),
    })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    await user.click(screen.getByRole('button', { name: '▶ Сформировать сценарий' }))
    const busy = screen.getByRole('button', { name: 'Формирование…' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    create.open()
    await screen.findByRole('heading', { name: 'Постепенное замедление', level: 2 })
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts`)).toHaveLength(1)
  })

  it('ошибка сервера при создании — текст сервера, форма с введёнными значениями остаётся', async () => {
    const { user, fetch } = setup('/scenarios/new', {
      [`POST ${ORG}/scenario-drafts`]: errorReply(422, 'validation_error', 'Описание слишком короткое.'),
    })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    await user.click(screen.getByRole('button', { name: '▶ Сформировать сценарий' }))
    expect(await screen.findByText('Описание слишком короткое.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '▶ Сформировать сценарий' })).toBeEnabled()
    expect(screen.getByDisplayValue(DEFAULT_DESCRIPTION)).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/scenarios\/new$/)
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/generate`)).toHaveLength(0)
  })

  it('обрыв сети — понятный текст, а не «undefined»', async () => {
    const { user } = setup('/scenarios/new', { [`POST ${ORG}/scenario-drafts`]: { networkError: true } })
    await screen.findByText('Цикл 30 с · 2 гнезда · задание 1500 шт')
    await user.click(screen.getByRole('button', { name: '▶ Сформировать сценарий' }))
    expect(await screen.findByText('Нет связи с сервером.')).toBeInTheDocument()
  })
})

describe('ScenarioNewPage: черновик', () => {
  it('черновик из адреса открывается после перезагрузки: параметры, условия, проверка', async () => {
    await openDraft(makeDraft())
    expect(screen.getByText('TPA-01 · 21 дней · 1 смена в день 08:00, 8 ч · цикл 30 с × 2')).toBeInTheDocument()
    expect(rejectInput()).toHaveValue(0.05)
    expect(screen.getByRole('spinbutton', { name: /Рост цикла/ })).toHaveValue(1.3)
    expect(screen.getByText('цикл 30 → 39.0 с')).toBeInTheDocument()
    expect(screen.getByText('5.0% выпуска')).toBeInTheDocument()
    expect(screen.getByRole('spinbutton', { name: /Задание на смену/ })).toHaveValue(1500)
    expect(screen.getByRole('checkbox', { name: /Задержки сырья/ })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: /Пропуски связи/ })).toBeChecked()
    expect(screen.getByRole('combobox', { name: 'Фоновые остановки' })).toHaveValue('mixed')
    expect(screen.getByText('✓ Условия проверены')).toBeInTheDocument()
    expect(launchButton()).toBeEnabled()
    // без правок нечего проверять — кнопки «Проверить условия» нет
    expect(screen.queryByRole('button', { name: 'Проверить условия' })).not.toBeInTheDocument()
  })

  it('черновик из адреса не открылся — ошибка видна, а не пустая форма молча', async () => {
    setup('/scenarios/new?draft=dr-x', {
      [`GET ${ORG}/scenario-drafts/dr-x`]: errorReply(404, 'not_found', 'Черновик не найден.'),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен в вашей области.')
  })

  it('ИИ недоступен — условия ручные и так и помечены, без значка «с ИИ»', async () => {
    await openDraft(
      makeDraft({ effects_origin: 'manual', ai_error: 'Модель не ответила.', ai_explanation: 'старое объяснение' }),
    )
    expect(
      screen.getByText('ИИ не сформировал условия. Модель не ответила. Текущие условия можно изменить вручную.'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Составлено с ИИ')).not.toBeInTheDocument()
    // объяснение ИИ к ручным условиям не относится
    expect(screen.queryByText('Пояснение ИИ')).not.toBeInTheDocument()
  })

  it('условия не прошли проверку — ошибки с подписями полей, запуск заблокирован; предупреждения видны', async () => {
    await openDraft(
      makeDraft({
        validation: {
          ok: false,
          errors: [
            { field: 'effects.reject_rate', message: 'не больше 0,5' },
            { field: 'spec.custom', message: 'неизвестное поле' },
          ],
          warnings: [{ field: 'baseline.target_good', message: 'Задание выше нормы станка' }],
        },
      }),
    )
    expect(screen.getByText('Условия не прошли проверку — запуск заблокирован')).toBeInTheDocument()
    expect(screen.getByText('Доля брака: не больше 0,5')).toBeInTheDocument()
    expect(screen.getByText('spec.custom: неизвестное поле')).toBeInTheDocument()
    expect(screen.getByText('⚠ Задание выше нормы станка')).toBeInTheDocument()
    expect(screen.queryByText('✓ Условия проверены')).not.toBeInTheDocument()
    expect(launchButton()).toBeDisabled()
  })

  it('предупреждения не блокируют запуск', async () => {
    await openDraft(
      makeDraft({ validation: { ok: true, errors: [], warnings: [{ field: 'x', message: 'Много пропусков связи' }] } }),
    )
    expect(screen.getByText('⚠ Много пропусков связи')).toBeInTheDocument()
    expect(launchButton()).toBeEnabled()
  })

  it('«Проверить условия»: PATCH со всеми правками и ревизией, ответ сервера заменяет проверку', async () => {
    const d = makeDraft({ revision: 3 })
    const effects = {
      cycle_multiplier_end: 1.5,
      reject_rate: 0.6,
      raw_material_delays: false,
      signal_gaps: false,
      stop_profile: 'short_failures' as const,
    }
    const checked = withEffects(d, effects, {
      revision: 4,
      description: 'Брак растёт',
      spec: { ...d.spec, effects, baseline: { ...d.spec.baseline, target_good: 1400 } },
      validation: { ok: false, errors: [{ field: 'effects.reject_rate', message: 'не больше 0,5' }], warnings: [] },
    })
    const { user, fetch } = await openDraft(d, { [`PATCH ${ORG}/scenario-drafts/dr-1`]: reply(checked) })
    await setNumber(user, screen.getByRole('spinbutton', { name: /Рост цикла/ }), '1.5')
    expect(screen.getByText('цикл 30 → 45.0 с')).toBeInTheDocument()
    await setNumber(user, rejectInput(), '0.6')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Фоновые остановки' }), 'short_failures')
    await user.click(screen.getByRole('checkbox', { name: /Задержки сырья/ }))
    await user.click(screen.getByRole('checkbox', { name: /Пропуски связи/ }))
    await setNumber(user, screen.getByRole('spinbutton', { name: /Задание на смену/ }), '1400')
    const desc = screen.getByRole('textbox', { name: 'Что моделируем' })
    await user.clear(desc)
    await user.type(desc, 'Брак растёт')
    expect(screen.getByText('Изменения не сохранены — сохранятся при запуске или проверке.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Проверить условия' }))
    expect(await screen.findByText('Доля брака: не больше 0,5')).toBeInTheDocument()
    expect(fetch.callsTo('PATCH', `${ORG}/scenario-drafts/dr-1`)[0].body).toEqual({
      expected_revision: 3,
      effects,
      baseline: { target_good: 1400 },
      description: 'Брак растёт',
    })
    // после ответа правок нет, условия не прошли — запуск заблокирован
    expect(screen.queryByText(/Изменения не сохранены/)).not.toBeInTheDocument()
    expect(launchButton()).toBeDisabled()
  })

  it('пока идёт проверка — «Сохраняем…», кнопки заблокированы, второй PATCH со старой ревизией не уходит', async () => {
    const d = makeDraft()
    const patch = gate(reply(withEffects(d, { reject_rate: 0.08 }, { revision: 4 })))
    const { user, fetch } = await openDraft(d, { [`PATCH ${ORG}/scenario-drafts/dr-1`]: patch.handler })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(screen.getByRole('button', { name: 'Проверить условия' }))
    const saving = screen.getByRole('button', { name: 'Сохраняем…' })
    expect(saving).toBeDisabled()
    expect(launchButton()).toBeDisabled()
    await user.click(saving)
    patch.open()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Сохраняем…' })).not.toBeInTheDocument())
    expect(fetch.callsTo('PATCH', `${ORG}/scenario-drafts/dr-1`)).toHaveLength(1)
  })

  it('конфликт ревизии (409) — текст сервера, правки пользователя не теряются', async () => {
    const { user } = await openDraft(makeDraft(), {
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: errorReply(
        409,
        'conflict',
        'Черновик изменён в другой вкладке. Обновите данные.',
      ),
    })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(screen.getByRole('button', { name: 'Проверить условия' }))
    expect(await screen.findByText('Черновик изменён в другой вкладке. Обновите данные.')).toBeInTheDocument()
    expect(rejectInput()).toHaveValue(0.08)
    expect(screen.getByText(/Изменения не сохранены/)).toBeInTheDocument()
  })

  // ТЗ (экран 05): «До результата нельзя показывать успешную проверку» — проверка относится к прежней версии
  it('после правки условий нет «Условия проверены» до ответа сервера, вместо этого — «проверка после сохранения»', async () => {
    const { user } = await openDraft(makeDraft())
    expect(screen.getByText('✓ Условия проверены')).toBeInTheDocument()
    await setNumber(user, rejectInput(), '0.9')
    expect(screen.getByText(/Изменения не сохранены/)).toBeInTheDocument()
    expect(screen.queryByText('✓ Условия проверены')).not.toBeInTheDocument()
    expect(screen.getByText('Условия изменены — проверка после сохранения')).toBeInTheDocument()
  })

  it('«Сформировать заново»: несохранённые правки сначала сохраняются, затем generate; поля — из ответа', async () => {
    const d = makeDraft()
    const regenerated = withEffects(d, { cycle_multiplier_end: 1.6 }, { revision: 5 })
    const { user, fetch } = await openDraft(d, {
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: reply(withEffects(d, { reject_rate: 0.08 }, { revision: 4 })),
      [`POST ${ORG}/scenario-drafts/dr-1/generate`]: reply(regenerated),
    })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(screen.getByRole('button', { name: 'Сформировать заново по описанию' }))
    await waitFor(() => expect(screen.getByRole('spinbutton', { name: /Рост цикла/ })).toHaveValue(1.6))
    const order = fetch.calls.filter((c) => c.path.includes('/scenario-drafts/')).map((c) => `${c.method} ${c.path}`)
    expect(order.slice(-2)).toEqual([`PATCH ${ORG}/scenario-drafts/dr-1`, `POST ${ORG}/scenario-drafts/dr-1/generate`])
    // в поле — значение из ответа сервера, а не локальная правка
    expect(rejectInput()).toHaveValue(0.05)
  })

  it('«Сформировать заново» без правок — сразу generate, без PATCH; ошибка — текст сервера', async () => {
    const { user, fetch } = await openDraft(makeDraft(), {
      [`POST ${ORG}/scenario-drafts/dr-1/generate`]: errorReply(503, 'ai_unavailable', 'Модель недоступна.'),
    })
    await user.click(screen.getByRole('button', { name: 'Сформировать заново по описанию' }))
    expect(await screen.findByText('Модель недоступна.')).toBeInTheDocument()
    expect(fetch.callsTo('PATCH', `${ORG}/scenario-drafts/dr-1`)).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Сформировать заново по описанию' })).toBeEnabled()
  })

  it('«Предложить другой вариант» сохраняет правки и показывает предложенные условия до запуска', async () => {
    const d = makeDraft()
    const path = `${ORG}/scenario-drafts/${d.id}`
    const saved = withEffects(d, { reject_rate: 0.08 }, { revision: 4 })
    const proposed = withEffects(
      saved,
      { stop_profile: 'short_failures' },
      {
        ai_explanation: 'Добавлены краткие отказы.',
        revision: 5,
      },
    )
    const pending = gate(reply(proposed))
    const { user, fetch } = await openDraft(d, {
      [`PATCH ${path}`]: reply(saved),
      [`POST ${path}/generate?intent=suggest`]: pending.handler,
    })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(screen.getByRole('button', { name: 'Предложить другой вариант' }))
    expect(screen.getByRole('button', { name: 'ИИ подбирает вариант…' })).toBeDisabled()
    expect(rejectInput()).toBeDisabled()
    expect(launchButton()).toBeDisabled()
    await waitFor(() =>
      expect(fetch.calls.filter((call) => call.method !== 'GET').map((call) => call.url)).toEqual([
        path,
        `${path}/generate?intent=suggest`,
      ]),
    )
    pending.open()
    expect(await screen.findByText(/Добавлены краткие отказы/)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Фоновые остановки' })).toHaveValue('short_failures'),
    )
    expect(launchButton()).toBeEnabled()
    expect(fetch.callsTo('POST', `${path}/publish`)).toHaveLength(0)
  })

  it('если ИИ не смог предложить вариант, редактор показывает ошибку и текущий профиль', async () => {
    const d = withEffects(makeDraft(), { stop_profile: 'changeover' })
    const { user } = await openDraft(d, {
      [`POST ${ORG}/scenario-drafts/dr-1/generate?intent=suggest`]: reply({
        ...d,
        ai_error: 'Не удалось получить другой вариант.',
        revision: d.revision + 1,
      }),
    })
    await user.click(screen.getByRole('button', { name: 'Предложить другой вариант' }))
    expect(await screen.findByText(/Не удалось получить другой вариант/)).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Фоновые остановки' })).toHaveValue('changeover')
    expect(screen.getByRole('button', { name: 'Предложить другой вариант' })).toBeEnabled()
  })

  it('«Сформировать заново»: сохранение не удалось — generate не вызывается', async () => {
    const { user, fetch } = await openDraft(makeDraft(), {
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: errorReply(409, 'conflict', 'Запись изменилась. Обновите данные.'),
      [`POST ${ORG}/scenario-drafts/dr-1/generate`]: reply(makeDraft()),
    })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(screen.getByRole('button', { name: 'Сформировать заново по описанию' }))
    expect(await screen.findByText('Запись изменилась. Обновите данные.')).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/generate`)).toHaveLength(0)
  })

  it('«Новый черновик» возвращает к форме и убирает черновик из адреса', async () => {
    const { user } = await openDraft(makeDraft())
    await user.click(screen.getByRole('button', { name: 'Новый черновик' }))
    expect(await screen.findByRole('heading', { name: 'Основные параметры' })).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/scenarios\/new$/)
  })
})

describe('ScenarioNewPage: запуск', () => {
  const launchRoutes: MockRoutes = {
    [`POST ${ORG}/scenario-drafts/dr-1/publish`]: reply({ version_id: 'ver-7' }),
    [`POST ${ORG}/scenarios/ver-7/runs`]: reply({ id: 'run-9' }, 201),
  }

  it('публикует версию и запускает прогон со скоростью сценария и seed; затем — экран прогона', async () => {
    const { user, fetch } = await openDraft(makeDraft(), launchRoutes)
    await user.click(screen.getByText('Дополнительные параметры'))
    const seed = screen.getByRole('textbox', { name: /Seed/ })
    await user.type(seed, '4a2')
    // в поле seed остаются только цифры
    expect(seed).toHaveValue('42')
    await user.click(launchButton())

    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-9'))
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/publish`)).toHaveLength(1)
    expect(fetch.callsTo('POST', `${ORG}/scenarios/ver-7/runs`)[0].body).toEqual({ speed: 5000, seed: 42 })
    // без правок сохранять нечего
    expect(fetch.callsTo('PATCH', `${ORG}/scenario-drafts/dr-1`)).toHaveLength(0)
  })

  it('пустой seed уходит как null — сервер выберет случайный и сохранит его', async () => {
    const { user, fetch } = await openDraft(makeDraft(), launchRoutes)
    await user.click(launchButton())
    await waitFor(() => expect(fetch.callsTo('POST', `${ORG}/scenarios/ver-7/runs`)).toHaveLength(1))
    expect(fetch.callsTo('POST', `${ORG}/scenarios/ver-7/runs`)[0].body).toEqual({ speed: 5000, seed: null })
  })

  it('с несохранёнными правками запуск доступен даже у непроверенных условий: сначала PATCH, затем запуск', async () => {
    const bad = makeDraft({
      validation: { ok: false, errors: [{ field: 'effects.reject_rate', message: 'не больше 0,5' }], warnings: [] },
      spec: { ...makeDraft().spec, effects: { ...makeDraft().spec.effects, reject_rate: 0.9 } },
    })
    const fixed = withEffects(
      bad,
      { reject_rate: 0.08 },
      { revision: 4, validation: { ok: true, errors: [], warnings: [] } },
    )
    const { user, fetch } = await openDraft(bad, {
      ...launchRoutes,
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: reply(fixed),
    })
    expect(launchButton()).toBeDisabled()
    await setNumber(user, rejectInput(), '0.08')
    expect(launchButton()).toBeEnabled()
    await user.click(launchButton())
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-9'))
    const order = fetch.calls.filter((c) => c.method !== 'GET').map((c) => c.path)
    expect(order).toEqual([
      `${ORG}/scenario-drafts/dr-1`,
      `${ORG}/scenario-drafts/dr-1/publish`,
      `${ORG}/scenarios/ver-7/runs`,
    ])
  })

  it('сохранённые правки не прошли проверку — запуск не идёт, понятное сообщение', async () => {
    const d = makeDraft()
    const rejected = withEffects(
      d,
      { reject_rate: 0.9 },
      {
        revision: 4,
        validation: { ok: false, errors: [{ field: 'effects.reject_rate', message: 'не больше 0,5' }], warnings: [] },
      },
    )
    const { user, fetch } = await openDraft(d, {
      ...launchRoutes,
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: reply(rejected),
    })
    await setNumber(user, rejectInput(), '0.9')
    await user.click(launchButton())
    expect(await screen.findByText('Запуск заблокирован: исправьте условия.')).toBeInTheDocument()
    expect(screen.getByText('Доля брака: не больше 0,5')).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/publish`)).toHaveLength(0)
    expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/new?draft=dr-1')
  })

  it('сохранение перед запуском не удалось — публикации нет', async () => {
    const { user, fetch } = await openDraft(makeDraft(), {
      ...launchRoutes,
      [`PATCH ${ORG}/scenario-drafts/dr-1`]: { networkError: true },
    })
    await setNumber(user, rejectInput(), '0.08')
    await user.click(launchButton())
    expect(await screen.findByText('Нет связи с сервером.')).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/publish`)).toHaveLength(0)
  })

  it('ошибка запуска — текст сервера, остаёмся на черновике, кнопка снова доступна', async () => {
    const { user } = await openDraft(makeDraft(), {
      ...launchRoutes,
      [`POST ${ORG}/scenarios/ver-7/runs`]: errorReply(403, 'forbidden', 'Нет права запускать прогоны.'),
    })
    await user.click(launchButton())
    expect(await screen.findByText('Нет права запускать прогоны.')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/new?draft=dr-1')
    expect(launchButton()).toBeEnabled()
  })

  it('во время запуска кнопка показывает «Запуск…» и заблокирована', async () => {
    const publish = gate(reply({ version_id: 'ver-7' }))
    const { user, fetch } = await openDraft(makeDraft(), {
      ...launchRoutes,
      [`POST ${ORG}/scenario-drafts/dr-1/publish`]: publish.handler,
    })
    await user.click(launchButton())
    expect(screen.getByRole('button', { name: 'Запуск…' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Запуск…' }))
    publish.open()
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scenarios/runs/run-9'))
    expect(fetch.callsTo('POST', `${ORG}/scenario-drafts/dr-1/publish`)).toHaveLength(1)
  })
})
