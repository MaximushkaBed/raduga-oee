/**
 * Тонкий клиент HTTP API (`/api/v1/...`).
 *
 * Сессия — httpOnly-cookie (ADR-0007), поэтому токенов в коде нет: все запросы идут с
 * `credentials: 'same-origin'`. Ошибки сервера приходят в виде `{ error: { code, message, details } }`
 * и превращаются в `ApiError`, чтобы экраны показывали текст сервера, а не «undefined».
 */

/** Ошибка запроса к API. `status = 0` — сеть недоступна или ответ не получен. */
export class ApiError extends Error {
  status: number
  code: string
  details: unknown
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

/** Выполняет запрос; JSON-тело сериализуется само, `FormData` (загрузка CSV) уходит как есть. */
async function request<T>(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: { ...headers } }
  if (body instanceof FormData) {
    // Content-Type с границей multipart браузер выставит сам
    init.body = body
  } else if (body !== undefined) {
    init.body = JSON.stringify(body)
    ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
  }
  let res: Response
  try {
    res = await fetch(url, init)
  } catch {
    throw new ApiError(0, 'network', 'Нет связи с сервером.')
  }
  // пустое тело (например, 204) — это null, а не ошибка разбора JSON
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) {
    const err = data?.error ?? {}
    throw new ApiError(res.status, err.code ?? 'error', err.message ?? `Ошибка ${res.status}`, err.details)
  }
  return data as T
}

/** Методы API. `headers` нужны для `Idempotency-Key` при сохранении решения мастера. */
export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  post: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>('POST', url, body, headers),
  put: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>('PUT', url, body, headers),
  patch: <T>(url: string, body?: unknown) => request<T>('PATCH', url, body),
}

/** Адрес ресурса организации: `/api/v1/organizations/{org}{path}`; slug экранируется. */
export const orgUrl = (org: string, path: string) => `/api/v1/organizations/${encodeURIComponent(org)}${path}`

/** Строка запроса из параметров; пустые и `null` пропускаются, чтобы не слать `?source=&shift=`. */
export function qs(params: Record<string, string | undefined | null>) {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v) p.set(k, v)
  const s = p.toString()
  return s ? `?${s}` : ''
}
