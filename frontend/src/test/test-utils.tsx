/**
 * Помощники тестов: мок `fetch` по таблице маршрутов и рендер с роутером и сессией.
 *
 * Мок отвечает настоящими `Response`, поэтому через него проходит весь `shared/api.ts` (разбор ошибок,
 * пустое тело 204), а не подменённый `api`. Незамоканный адрес — ответ 501 с текстом «Нет мока…»
 * и запись в `unmatched`: тест видит ошибку на экране, а не зависает.
 */
import type { ReactElement, ReactNode } from 'react'
import { render, type RenderOptions } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, type InitialEntry } from 'react-router-dom'
import { vi } from 'vitest'
import { SessionProvider } from '../app/SessionProvider'
import type { Capabilities, Me } from '../shared/types'

/** Ответ мока. `networkError` — `fetch` отклоняется, как при обрыве сети. `delay` — задержка ответа, мс. */
export interface MockReply {
  status?: number
  body?: unknown
  delay?: number
  networkError?: boolean
}

/** Запрос, каким его увидел мок. `body` — разобранный JSON, `FormData` или `undefined`. */
export interface RecordedRequest {
  method: string
  /** Путь с query, без origin: `/api/v1/organizations/demo/shifts?source=x`. */
  url: string
  path: string
  search: URLSearchParams
  headers: Record<string, string>
  body: unknown
  init: RequestInit
}

export type MockHandler = MockReply | ((req: RecordedRequest) => MockReply | Promise<MockReply>)

/**
 * Таблица маршрутов. Ключ — `'GET /api/v1/me'` (метод + путь) или просто `'/api/v1/me'` (любой метод).
 * Путь можно указать с query — тогда он сравнивается точно; без query совпадает с любым query.
 */
export type MockRoutes = Record<string, MockHandler>

/** Ответ API с JSON-телом. */
export const reply = (body: unknown, status = 200): MockReply => ({ status, body })
/**
 * Обработчик, отдающий ответы по очереди: первый запрос — первый ответ и т. д.; последний ответ
 * повторяется. Удобно для опроса: `sequence(reply(running), reply(running), reply(done))`.
 */
export function sequence(...replies: MockReply[]): (req: RecordedRequest) => MockReply {
  let i = 0
  return () => replies[Math.min(i++, replies.length - 1)]
}

/**
 * Ответ, который приходит, только когда тест вызовет `release()`. Для проверки состояния «запрос идёт»
 * (кнопка заблокирована, «Сохранение…») без гонки с таймером `delay`.
 */
export function gated(r: MockReply) {
  let release!: () => void
  const opened = new Promise<void>((resolve) => (release = resolve))
  const handler = async (): Promise<MockReply> => {
    await opened
    return r
  }
  return { handler, release }
}

/** Ответ API в формате ошибки контракта `{ error: { code, message, details } }`. */
export const errorReply = (status: number, code: string, message: string, details?: unknown): MockReply => ({
  status,
  body: { error: { code, message, details } },
})

function toRequest(input: RequestInfo | URL, init: RequestInit = {}): RecordedRequest {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const u = new URL(raw, 'http://localhost')
  const headers: Record<string, string> = {}
  new Headers(init.headers).forEach((v, k) => (headers[k] = v))
  let body: unknown = init.body ?? undefined
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      // не JSON — оставляем строку
    }
  }
  return {
    method: (init.method ?? 'GET').toUpperCase(),
    url: u.pathname + u.search,
    path: u.pathname,
    search: u.searchParams,
    headers,
    body,
    init,
  }
}

function findHandler(routes: MockRoutes, req: RecordedRequest): MockHandler | undefined {
  return (
    routes[`${req.method} ${req.url}`] ?? routes[`${req.method} ${req.path}`] ?? routes[req.url] ?? routes[req.path]
  )
}

/**
 * Подменяет глобальный `fetch` моком по таблице маршрутов (`vi.stubGlobal`, снимается после теста).
 * Маршруты можно дополнять по ходу теста: `mock.routes['POST /x'] = reply(...)`.
 */
export function mockFetch(routes: MockRoutes = {}) {
  const calls: RecordedRequest[] = []
  const unmatched: string[] = []
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = toRequest(input, init)
    calls.push(req)
    const handler = findHandler(routes, req)
    if (!handler) {
      unmatched.push(`${req.method} ${req.url}`)
      return new Response(
        JSON.stringify({ error: { code: 'unmocked', message: `Нет мока для ${req.method} ${req.url}` } }),
        {
          status: 501,
        },
      )
    }
    const r = typeof handler === 'function' ? await handler(req) : handler
    if (r.delay) await new Promise((resolve) => setTimeout(resolve, r.delay))
    if (r.networkError) throw new TypeError('Failed to fetch')
    const status = r.status ?? 200
    // у 204/205/304 тела быть не может — иначе конструктор Response бросит исключение
    const noBody = status === 204 || status === 205 || status === 304 || r.body === undefined
    return new Response(noBody ? null : JSON.stringify(r.body), {
      status,
      headers: noBody ? undefined : { 'Content-Type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fn)
  return {
    fn,
    routes,
    calls,
    unmatched,
    /** Запросы с данным методом и путём (без query). */
    callsTo: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path),
  }
}

/** Пользователь демо-организации с одной ролью на всю организацию. */
export function makeMe(overrides: Partial<Me> = {}): Me {
  return {
    user: { username: 'manager', display_name: 'Руководитель Демо' },
    organizations: [
      {
        slug: 'demo',
        title: 'ТОО «Радуга»',
        assignments: [{ role: 'manager', role_title: 'Руководитель', scope_type: 'organization', scope_ids: [] }],
      },
    ],
    ...overrides,
  }
}

/** Разрешения: перечисленные — на всех станках (`any: true`), остальные отсутствуют (запрет по умолчанию). */
export function makeCaps(permissions: string[] = ['production.read'], overrides: Partial<Capabilities> = {}) {
  const caps: Capabilities = {
    organization: { slug: 'demo', title: 'ТОО «Радуга»' },
    roles: ['manager'],
    permissions: Object.fromEntries(permissions.map((p) => [p, { any: true, machines: ['TPA-01', 'TPA-02'] }])),
    sources: [{ slug: 'training-01', title: 'Учебный набор', kind: 'training' }],
    ...overrides,
  }
  return caps
}

export interface RenderAppOptions extends Omit<RenderOptions, 'wrapper'> {
  /**
   * Начальный адрес, например `/shifts/s1?source=training-01`, или запись истории с `state`:
   * `{ pathname: '/login', state: { from: '/shifts' } }`.
   */
  route?: InitialEntry
  /** Шаблон маршрута для `useParams`, например `/shifts/:id`. Без него `ui` рендерится на любом адресе. */
  path?: string
  /** Кто вошёл: `null` — сессии нет (`/me` отвечает 401). По умолчанию — `makeMe()`. */
  me?: Me | null
  /** Разрешения в каждой организации пользователя. По умолчанию — `makeCaps()`. */
  caps?: Capabilities
  /** Разрешения по slug организации — для тестов переключения организаций; перекрывает `caps`. */
  capsByOrg?: Record<string, Capabilities>
  /** Дополнительные маршруты API для страницы. */
  routes?: MockRoutes
}

/** Текущий адрес роутера в DOM (`data-testid="location"`): так тест проверяет переходы и редиректы. */
export function LocationProbe() {
  const loc = useLocation()
  return (
    // div, а не <output>: у <output> неявная роль status, и она мешала бы искать индикатор загрузки
    <div data-testid="location" data-state={loc.state == null ? '' : JSON.stringify(loc.state)}>
      {loc.pathname + loc.search}
    </div>
  )
}

/**
 * Рендер страницы как в приложении: `MemoryRouter` → `SessionProvider` → `ui`.
 * Сессия грузится через тот же мок `fetch`: `/api/v1/me` и `/capabilities` первой организации
 * подставляются автоматически, если не переопределены в `routes`.
 */
export function renderWithApp(ui: ReactElement, opts: RenderAppOptions = {}) {
  const { route = '/', path, me = makeMe(), caps = makeCaps(), capsByOrg = {}, routes = {}, ...rest } = opts
  const sessionRoutes: MockRoutes = {
    'GET /api/v1/me': me ? reply(me) : errorReply(401, 'unauthorized', 'Требуется вход.'),
    'POST /api/v1/auth/logout': { status: 204 },
  }
  for (const o of me?.organizations ?? [])
    sessionRoutes[`GET /api/v1/organizations/${encodeURIComponent(o.slug)}/capabilities`] = reply(
      capsByOrg[o.slug] ?? caps,
    )
  const mock = mockFetch({ ...sessionRoutes, ...routes })

  const Wrapper = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[route]}>
      <SessionProvider>
        {path ? (
          <Routes>
            <Route path={path} element={children} />
            <Route path="*" element={<div data-testid="unmatched-route" />} />
          </Routes>
        ) : (
          children
        )}
        <LocationProbe />
      </SessionProvider>
    </MemoryRouter>
  )
  return { ...render(ui, { wrapper: Wrapper, ...rest }), fetch: mock }
}
