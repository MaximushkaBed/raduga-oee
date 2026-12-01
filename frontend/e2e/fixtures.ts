/**
 * Общие фикстуры сквозных тестов: пароль демо-учёток, вход под ролью, запросы к API от имени
 * вошедшего пользователя и объекты страниц (Page Object) для входа и оболочки приложения.
 *
 * Пароль берётся из `DEMO_PASSWORD` окружения, иначе из `.env` в корне репозитория — тем же
 * способом, что и у бэкенда (`backend/app/core/config.py`). Он нигде не печатается: при ошибке входа
 * в сообщении только логин и код ответа.
 *
 * Данные одной базы общие для всех тестов прогона, поэтому каждый тест, который что-то меняет
 * (решение мастера, прогон, приглашение), работает со своим объектом — так тесты не зависят
 * от порядка и параллельных воркеров.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test as base, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'

export const ORG = 'raduga-demo'
export const ORG_B = 'org-b'
export const SOURCE = 'training-01'

/** Пароль демо-учёток (DEMO_PASSWORD). Только для подстановки в форму или запрос — не выводить. */
export function demoPassword(): string {
  if (process.env.DEMO_PASSWORD) return process.env.DEMO_PASSWORD
  const envFile = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')
  let text = ''
  try {
    text = readFileSync(envFile, 'utf-8')
  } catch {
    throw new Error('Не найден DEMO_PASSWORD: задайте его в окружении или в .env в корне репозитория.')
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.startsWith('DEMO_PASSWORD=')) continue
    const value = line
      .slice('DEMO_PASSWORD='.length)
      .trim()
      .replace(/^["']|["']$/g, '')
    if (value) return value
  }
  throw new Error('В .env нет DEMO_PASSWORD.')
}

/**
 * Демо-учётки из `spec/contracts/demo_accounts.example.json` (их создаёт `python -m app.demo.seed demo`)
 * и `bob` — мастер второй организации из `backend/tools/seed_test_org.py`.
 */
export type Username = 'sergey' | 'anna' | 'dmitry' | 'irina' | 'alexey' | 'maintenance' | 'quality' | 'viewer' | 'bob'

/** Входит через API: cookie сессии попадает в контекст браузера страницы (общий с `page.request`). */
export async function apiLogin(request: APIRequestContext, username: string, password = demoPassword()) {
  const r = await request.post('/api/v1/auth/login', { data: { username, password } })
  // в сообщении нет пароля — только логин и статус
  expect(r.status(), `вход ${username}`).toBe(200)
}

/** Запросы к API от имени вошедшего пользователя — чтобы найти объекты по внешним номерам (S01, TPA-02). */
export class Api {
  private readonly request: APIRequestContext
  readonly org: string

  constructor(request: APIRequestContext, org: string = ORG) {
    this.request = request
    this.org = org
  }

  url(path: string) {
    return `/api/v1/organizations/${this.org}${path}`
  }

  async get<T>(path: string): Promise<T> {
    const r = await this.request.get(this.url(path))
    expect(r.status(), `GET ${path}`).toBe(200)
    return (await r.json()) as T
  }

  async post<T>(path: string, data?: unknown): Promise<T> {
    const r = await this.request.post(this.url(path), { data })
    expect([200, 201, 202], `POST ${path}: ${r.status()}`).toContain(r.status())
    return (await r.json()) as T
  }

  /**
   * id смены по номеру из CSV (S01…; номера уникальны в источнике). id — UUID и меняется при каждом
   * seed, поэтому в тестах его не хранят. В учебном наборе S01, S03, … — TPA-01, S02, S04, … — TPA-02.
   */
  async shiftId(external: string, source = SOURCE): Promise<string> {
    const { data } = await this.get<{ data: { id: string; external_id: string }[] }>(`/shifts?source=${source}`)
    const s = data.find((x) => x.external_id === external)
    if (!s) throw new Error(`Смена ${external} не найдена в ${source}`)
    return s.id
  }

  /** Остановки смены по порядку времени. */
  async events(shiftId: string, source = SOURCE) {
    const { data } = await this.get<{ data: { id: string; start: string; review_status: string }[] }>(
      `/events?source=${source}&shift=${shiftId}&status=all`,
    )
    return data
  }
}

/** Экран входа `/login`. */
export class LoginScreen {
  readonly username: Locator
  readonly password: Locator
  readonly submit: Locator
  readonly page: Page

  constructor(page: Page) {
    this.page = page
    this.username = page.getByLabel('Логин')
    this.password = page.getByLabel('Пароль')
    this.submit = page.getByRole('button', { name: 'Войти' })
  }

  async goto() {
    await this.page.goto('/login')
  }

  async login(username: string, password = demoPassword()) {
    if (!(await this.username.isVisible()))
      await this.page.getByRole('button', { name: 'Вход для сотрудников' }).click()
    await this.username.fill(username)
    await this.password.fill(password)
    await this.submit.click()
  }
}

/** Оболочка приложения: меню разделов, роли в шапке, меню профиля. */
export class AppShell {
  readonly mainNav: Locator
  readonly bottomNav: Locator
  readonly page: Page

  constructor(page: Page) {
    this.page = page
    this.mainNav = page.getByRole('navigation', { name: 'Основная навигация' })
    this.bottomNav = page.getByRole('navigation', { name: 'Служебные разделы' })
  }

  /** Подписи пунктов меню (ссылок) в порядке показа. */
  async menuLinks(): Promise<string[]> {
    const links = this.page.getByRole('navigation').getByRole('link')
    return (await links.allInnerTexts()).map((t) => t.trim())
  }

  /** Переход в раздел по пункту меню. */
  async open(section: string) {
    await this.page.getByRole('navigation').getByRole('link', { name: section, exact: true }).click()
  }

  async logout() {
    await this.page.getByRole('button', { name: /^Меню профиля/ }).click()
    await this.page.getByRole('menuitem', { name: 'Выйти' }).click()
  }
}

/** Текст ошибки для объекта вне области и чужой организации — один и тот же (ADR-0007, `ErrorBox`). */
export const NOT_FOUND_TEXT = 'Объект не найден или недоступен в вашей области.'

interface Fixtures {
  /** Войти под демо-учёткой (через API, без формы) — для тестов, где вход не предмет проверки. */
  loginAs: (username: Username) => Promise<Api>
  /**
   * Отдельный API-клиент под другой учёткой, не связанный с браузером страницы: например, найти
   * id смены TPA-02, которую оператор в браузере видеть не должен. Закрывается после теста.
   */
  apiAs: (username: Username) => Promise<Api>
  shell: AppShell
}

export const test = base.extend<Fixtures>({
  loginAs: async ({ page }, use) => {
    await use(async (username) => {
      await apiLogin(page.request, username)
      return new Api(page.request, username === 'bob' ? ORG_B : ORG)
    })
  },
  apiAs: async ({ playwright, baseURL }, use) => {
    const contexts: APIRequestContext[] = []
    await use(async (username) => {
      const ctx = await playwright.request.newContext({ baseURL })
      contexts.push(ctx)
      await apiLogin(ctx, username)
      return new Api(ctx, username === 'bob' ? ORG_B : ORG)
    })
    await Promise.all(contexts.map((c) => c.dispose()))
  },
  shell: async ({ page }, use) => {
    await use(new AppShell(page))
  },
})

/** Новая учётка по приглашению владельца (API `/invitations` → `/invitations/accept-new`). */
export async function createInvitedUser(
  owner: Api,
  request: APIRequestContext,
  assignments: { role: string; scope_type: string; scope_ids: string[] }[],
  prefix: string,
): Promise<{ username: string; password: string }> {
  const inv = await owner.post<{ token: string }>('/invitations', { assignments, label: `e2e ${prefix}` })
  // тестовые значения, созданные в этом прогоне; база временная и удаляется после прогона
  const username = `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`
  const password = `e2e-${crypto.randomUUID()}`
  const r = await request.post('/api/v1/invitations/accept-new', {
    data: { token: inv.token, username, display_name: `E2E ${prefix}`, password },
  })
  expect(r.status(), 'принятие приглашения').toBe(200)
  return { username, password }
}

export { expect }
export type { Page }
