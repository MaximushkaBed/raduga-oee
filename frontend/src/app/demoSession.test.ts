import { describe, expect, it } from 'vitest'
import { errorReply, mockFetch, reply } from '../test/test-utils'
import { ApiError } from '../shared/api'
import { DEMO_ORG_KEY, demoErrorText, isDemoAvailable, savedDemoOrg, startDemoSession } from './demoSession'

describe('isDemoAvailable: проба режима пустым телом', () => {
  it('422 «укажите роль» — режим включён; роли в теле нет, поэтому сессия не открывается', async () => {
    const f = mockFetch({ 'POST /api/v1/demo/session': errorReply(422, 'validation_error', 'Укажите роль') })
    expect(await isDemoAvailable()).toBe(true)
    expect(f.calls[0].body).toEqual({})
  })

  it('404 — режим выключен; сетевая ошибка и 500 — тоже «нет»', async () => {
    mockFetch({ 'POST /api/v1/demo/session': errorReply(404, 'not_found', 'Маршрут не найден.') })
    expect(await isDemoAvailable()).toBe(false)
    mockFetch({ 'POST /api/v1/demo/session': { networkError: true } })
    expect(await isDemoAvailable()).toBe(false)
    mockFetch({ 'POST /api/v1/demo/session': errorReply(500, 'error', 'сбой') })
    expect(await isDemoAvailable()).toBe(false)
  })

  it('неожиданный 2xx на пустое тело не считается включённым режимом', async () => {
    mockFetch({ 'POST /api/v1/demo/session': reply({ ok: true }) })
    expect(await isDemoAvailable()).toBe(false)
  })
})

describe('startDemoSession', () => {
  it('шлёт только ключ роли и запоминает учебную организацию из ответа', async () => {
    const f = mockFetch({
      'POST /api/v1/demo/session': reply({ ok: true, role: 'admin', organization: 'raduga-demo-roles' }),
    })
    expect(await startDemoSession('admin')).toBe('raduga-demo-roles')
    expect(f.calls[0].body).toEqual({ role: 'admin' })
    expect(localStorage.getItem(DEMO_ORG_KEY)).toBe('raduga-demo-roles')
    expect(savedDemoOrg()).toBe('raduga-demo-roles')
  })
})

describe('demoErrorText', () => {
  it.each([
    [new ApiError(404, 'not_found', 'x'), 'Учебный вход на этом стенде выключен.'],
    [
      new ApiError(503, 'demo_not_ready', 'x'),
      'Учебный стенд ещё не подготовлен. Попросите администратора выполнить seed-команду.',
    ],
    [new ApiError(409, 'demo_unavailable', 'Учётка не соответствует эталону.'), 'Учётка не соответствует эталону.'],
    [new Error('boom'), 'Не удалось открыть учебную сессию.'],
  ])('%s', (e, text) => expect(demoErrorText(e)).toBe(text))
})
