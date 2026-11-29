/**
 * Тонкий клиент API: формат запросов (cookie-сессия, JSON/FormData, заголовки) и разбор ошибок контракта.
 */
import { describe, expect, it, vi } from 'vitest'
import { api, ApiError, errorText, orgUrl, qs } from './api'
import { errorReply, mockFetch, reply } from '../test/test-utils'

/** Ловит отклонение промиса и возвращает ошибку для подробных проверок. */
async function catchError(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (e) {
    return e
  }
  throw new Error('промис не отклонился')
}

describe('ApiError', () => {
  it('несёт статус, код, текст и детали; это Error', () => {
    const e = new ApiError(409, 'conflict', 'Запись уже изменена', { field: 'x' })
    expect(e).toBeInstanceOf(Error)
    expect(e.status).toBe(409)
    expect(e.code).toBe('conflict')
    expect(e.message).toBe('Запись уже изменена')
    expect(e.details).toEqual({ field: 'x' })
  })

  it('детали необязательны', () => {
    expect(new ApiError(500, 'error', 'x').details).toBeUndefined()
  })
})

describe('request: что уходит на сервер', () => {
  it('GET идёт с cookie-сессией (same-origin), без тела и Content-Type', async () => {
    const m = mockFetch({ 'GET /api/v1/me': reply({ ok: 1 }) })
    await expect(api.get('/api/v1/me')).resolves.toEqual({ ok: 1 })
    const [req] = m.calls
    expect(req.method).toBe('GET')
    expect(req.init.credentials).toBe('same-origin')
    expect(req.init.body).toBeUndefined()
    expect(req.headers['content-type']).toBeUndefined()
  })

  it('JSON-тело сериализуется и помечается Content-Type: application/json', async () => {
    const m = mockFetch({ 'POST /api/v1/auth/login': reply({ ok: true }) })
    await api.post('/api/v1/auth/login', { username: 'u', password: 'p' })
    const [req] = m.calls
    expect(req.init.credentials).toBe('same-origin')
    expect(req.init.body).toBe('{"username":"u","password":"p"}')
    expect(req.headers['content-type']).toBe('application/json')
  })

  it('FormData уходит как есть и без Content-Type — границу multipart ставит браузер', async () => {
    const m = mockFetch({ 'POST /upload': reply({ batch: 'b1' }) })
    const fd = new FormData()
    fd.append('file', new Blob(['a,b\n1,2'], { type: 'text/csv' }), 'cycles.csv')
    await api.post('/upload', fd)
    const [req] = m.calls
    expect(req.init.body).toBe(fd)
    expect(req.headers['content-type']).toBeUndefined()
  })

  it('заголовки вызывающего (Idempotency-Key) пробрасываются вместе с Content-Type', async () => {
    const m = mockFetch({ 'PUT /decision': reply({ version: 2 }) })
    await api.put('/decision', { category: 'failure' }, { 'Idempotency-Key': 'k-123' })
    const [req] = m.calls
    expect(req.method).toBe('PUT')
    expect(req.headers['idempotency-key']).toBe('k-123')
    expect(req.headers['content-type']).toBe('application/json')
  })

  it('переданный объект заголовков не мутируется', async () => {
    mockFetch({ 'POST /x': reply({}) })
    const headers = { 'Idempotency-Key': 'k' }
    await api.post('/x', { a: 1 }, headers)
    expect(headers).toEqual({ 'Idempotency-Key': 'k' })
  })

  it('POST без тела не шлёт ни тела, ни Content-Type', async () => {
    const m = mockFetch({ 'POST /api/v1/auth/logout': { status: 204 } })
    await api.post('/api/v1/auth/logout')
    expect(m.calls[0].init.body).toBeUndefined()
    expect(m.calls[0].headers['content-type']).toBeUndefined()
  })

  it('PATCH сериализует тело', async () => {
    const m = mockFetch({ 'PATCH /m/1': reply({}) })
    await api.patch('/m/1', { status: 'disabled' })
    expect(m.calls[0].method).toBe('PATCH')
    expect(m.calls[0].body).toEqual({ status: 'disabled' })
  })
})

describe('request: разбор ответа', () => {
  it('пустое тело (204) → null, а не ошибка разбора JSON', async () => {
    mockFetch({ 'POST /api/v1/auth/logout': { status: 204 } })
    await expect(api.post('/api/v1/auth/logout')).resolves.toBeNull()
  })

  it('пустое тело при 200 → тоже null', async () => {
    mockFetch({ 'GET /empty': { status: 200 } })
    await expect(api.get('/empty')).resolves.toBeNull()
  })

  it('ошибка контракта {error:{code,message,details}} → ApiError с полями сервера', async () => {
    mockFetch({
      'POST /x': errorReply(422, 'validation_error', 'Некорректный запрос.', { fields: ['body.category'] }),
    })
    const e = await catchError(api.post('/x', {}))
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({
      status: 422,
      code: 'validation_error',
      message: 'Некорректный запрос.',
      details: { fields: ['body.category'] },
    })
  })

  it('404 приходит со статусом 404 — экран сам решает, что показать (ADR-0007)', async () => {
    mockFetch({ 'GET /shift': errorReply(404, 'not_found', 'Смена не найдена') })
    await expect(api.get('/shift')).rejects.toMatchObject({ status: 404, code: 'not_found' })
  })

  it('ошибка без тела → код «error» и текст «Ошибка N»', async () => {
    mockFetch({ 'GET /x': { status: 502 } })
    await expect(api.get('/x')).rejects.toMatchObject({ status: 502, code: 'error', message: 'Ошибка 502' })
  })

  it('JSON-ошибка не по контракту (без поля error) → код «error» и текст «Ошибка N»', async () => {
    mockFetch({ 'GET /x': reply({ detail: 'Not Found' }, 404) })
    await expect(api.get('/x')).rejects.toMatchObject({ status: 404, code: 'error', message: 'Ошибка 404' })
  })

  it('сеть недоступна → ApiError со status 0 и текстом «Нет связи с сервером.»', async () => {
    mockFetch({ 'GET /x': { networkError: true } })
    const e = await catchError(api.get('/x'))
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ status: 0, code: 'network', message: 'Нет связи с сервером.' })
  })

  it('fetch вызывается ровно один раз — повторов за спиной экрана нет', async () => {
    const fn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fn)
    await expect(api.get('/x')).rejects.toBeInstanceOf(ApiError)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  // сервер без общего обработчика исключений отвечает на сбой текстом «Internal Server Error»,
  // прокси — HTML-страницей 502: экран должен получить ApiError, а не SyntaxError из JSON.parse
  it('не-JSON тело ошибки (500 text/plain) → ApiError «Ошибка 500», а не SyntaxError', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('Internal Server Error', { status: 500, headers: { 'Content-Type': 'text/plain' } }),
        ),
    )
    const e = await catchError(api.get('/x'))
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({ status: 500, message: 'Ошибка 500' })
  })
})

describe('request: нестандартные тела', () => {
  it('HTML-страница 502 от прокси → ApiError со статусом 502', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Bad Gateway</html>', { status: 502 })))
    await expect(api.get('/x')).rejects.toMatchObject({ status: 502, code: 'error', message: 'Ошибка 502' })
  })

  it('пустой message сервера заменяется на «Ошибка N», пустой code — на «error»', async () => {
    mockFetch({ 'GET /x': errorReply(400, '', '') })
    await expect(api.get('/x')).rejects.toMatchObject({ status: 400, code: 'error', message: 'Ошибка 400' })
  })

  it('успешный ответ не в JSON → ApiError bad_response, а не SyntaxError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<!doctype html>', { status: 200 })))
    const e = await catchError(api.get('/x'))
    expect(e).toBeInstanceOf(ApiError)
    expect(e).toMatchObject({
      status: 200,
      code: 'bad_response',
      message: 'Сервер вернул ответ в неожиданном формате.',
    })
  })

  it('JSON-null в ошибке не ломает разбор', async () => {
    mockFetch({ 'GET /x': reply(null, 500) })
    await expect(api.get('/x')).rejects.toMatchObject({ status: 500, message: 'Ошибка 500' })
  })
})

describe('orgUrl', () => {
  it('строит адрес ресурса организации', () => {
    expect(orgUrl('demo', '/shifts')).toBe('/api/v1/organizations/demo/shifts')
  })

  it('экранирует slug: «/», «?», «#» и пробелы не ломают путь', () => {
    expect(orgUrl('a/b', '/x')).toBe('/api/v1/organizations/a%2Fb/x')
    expect(orgUrl('a?b#c d', '/x')).toBe('/api/v1/organizations/a%3Fb%23c%20d/x')
  })

  it('экранирует не-ASCII slug', () => {
    expect(orgUrl('радуга', '')).toBe(`/api/v1/organizations/${encodeURIComponent('радуга')}`)
  })
})

describe('qs', () => {
  it('пустой набор → пустая строка без «?»', () => {
    expect(qs({})).toBe('')
  })

  it('пропускает пустые строки, null и undefined', () => {
    expect(qs({ source: '', shift: null, machine: undefined })).toBe('')
    expect(qs({ source: 'training-01', shift: '', machine: null, status: undefined })).toBe('?source=training-01')
  })

  it('сохраняет порядок и экранирует значения', () => {
    expect(qs({ source: 'a b', status: 'pending&x' })).toBe('?source=a+b&status=pending%26x')
  })
})

describe('errorText', () => {
  it('ApiError — текст сервера', () => {
    expect(errorText(new ApiError(409, 'version_conflict', 'Прогон изменился.'), 'Запасной текст')).toBe(
      'Прогон изменился.',
    )
  })

  it('сетевая ошибка клиента — тоже ApiError с понятным текстом', () => {
    expect(errorText(new ApiError(0, 'network', 'Нет связи с сервером.'), 'Запасной текст')).toBe(
      'Нет связи с сервером.',
    )
  })

  it('прочие исключения — запасной текст, а не их сообщение', () => {
    expect(errorText(new TypeError('x is undefined'), 'Не удалось сохранить.')).toBe('Не удалось сохранить.')
    expect(errorText('строка', 'Не удалось сохранить.')).toBe('Не удалось сохранить.')
    expect(errorText(undefined, 'Не удалось сохранить.')).toBe('Не удалось сохранить.')
  })
})
