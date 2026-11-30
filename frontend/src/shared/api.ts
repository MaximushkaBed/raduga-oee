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

/** Текст ошибки для экрана: сообщение сервера, а для прочих исключений — `fallback`. */
export function errorText(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback
}

/** Тело ошибки по контракту API: `{ error: { code, message, details } }`. */
interface ErrorBody {
  code?: string
  message?: string
  details?: unknown
}

/** Выполняет запрос; JSON-тело сериализуется само, `FormData` (загрузка CSV) уходит как есть. */
async function fetchResponse(
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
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
  if (!res.ok) {
    const data = parseJson(await res.text())
    const err: ErrorBody = (data.ok ? (data.value as { error?: ErrorBody } | null)?.error : undefined) ?? {}
    // `||`, а не `??`: сервер может прислать пустой message, и экран показал бы пустую ошибку
    throw new ApiError(res.status, err.code || 'error', err.message || `Ошибка ${res.status}`, err.details)
  }
  return res
}

async function request<T>(method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await fetchResponse(method, url, body, headers)
  const data = parseJson(await res.text())
  if (!data.ok) throw new ApiError(res.status, 'bad_response', 'Сервер вернул ответ в неожиданном формате.')
  return data.value as T
}

/**
 * Разбирает тело ответа. Не-JSON — не исключение: необработанная ошибка сервера приходит текстом
 * «Internal Server Error», а прокси отвечает HTML-страницей 502; экран должен увидеть `ApiError`
 * со статусом ответа, а не `SyntaxError`.
 */
function parseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  if (!text) return { ok: true, value: null }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false }
  }
}

/** Методы API. `headers` нужны для `Idempotency-Key` при сохранении решения мастера. */
export const api = {
  get: <T>(url: string) => request<T>('GET', url),
  file: async (url: string, mediaType: string): Promise<Blob> => {
    const res = await fetchResponse('GET', url)
    if (res.headers.get('content-type')?.split(';')[0] !== mediaType)
      throw new ApiError(res.status, 'bad_response', 'Сервер вернул ответ в неожиданном формате.')
    return res.blob()
  },
  /** Файл в ответ на POST (например, отчёт в Word по тексту из окна): тип проверяется так же, как у `file`. */
  postFile: async (url: string, body: unknown, mediaType: string): Promise<Blob> => {
    const res = await fetchResponse('POST', url, body)
    if (res.headers.get('content-type')?.split(';')[0] !== mediaType)
      throw new ApiError(res.status, 'bad_response', 'Сервер вернул ответ в неожиданном формате.')
    return res.blob()
  },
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
