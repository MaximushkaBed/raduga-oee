/**
 * Учебный вход «Мастер / Руководитель / Админ» без пароля для стенда жюри (`POST /api/v1/demo/session`).
 *
 * Сервер включает его только при `DEMO_MODE=on` и пускает лишь в подготовленные учётки отдельной
 * учебной организации (`backend/app/demo/routes.py`): логин, организацию и права клиент не выбирает,
 * только ключ роли. Сессия — обычная httpOnly-cookie, поэтому после входа интерфейс перечитывает
 * `/me` и разрешения, как после обычного входа (README бэкенда, раздел про учебный вход).
 */
import { api, ApiError } from '../shared/api'

export type DemoRole = 'master' | 'manager' | 'admin'

export const DEMO_ROLES: { role: DemoRole; title: string; hint: string }[] = [
  { role: 'master', title: 'Мастер', hint: 'разбирает остановки и сохраняет решение о причине' },
  { role: 'manager', title: 'Руководитель', hint: 'смотрит выпуск, простои и выполнение плана по станкам' },
  {
    role: 'admin',
    title: 'Админ',
    hint: 'проверяет источники данных и управляет участниками',
  },
]

const DEMO_URL = '/api/v1/demo/session'

/** Ключ localStorage: slug учебной организации из ответа сервера — по нему меню профиля узнаёт учебную сессию. */
export const DEMO_ORG_KEY = 'raduga.demoOrg'

/**
 * Включён ли учебный вход на этом стенде. Отдельного GET у сервера нет, поэтому спрашиваем тем же
 * маршрутом с пустым телом: при выключенном режиме сервер отвечает 404 ещё до разбора тела, при
 * включённом — 422 «укажите роль». Пустое тело сессию не открывает и ничего не меняет.
 */
export async function isDemoAvailable(): Promise<boolean> {
  try {
    await api.post(DEMO_URL, {})
    return false // 2xx на пустое тело не предусмотрен контрактом — не считаем это включённым режимом
  } catch (e) {
    return e instanceof ApiError && e.status === 422
  }
}

/** Открывает учебную сессию роли; возвращает slug учебной организации. Прежняя сессия браузера закрывается сервером. */
export async function startDemoSession(role: DemoRole): Promise<string> {
  const r = await api.post<{ ok: boolean; role: DemoRole; organization: string }>(DEMO_URL, { role })
  try {
    localStorage.setItem(DEMO_ORG_KEY, r.organization)
  } catch {
    /* без хранилища просто не покажем переключатель в меню профиля */
  }
  return r.organization
}

/** Slug учебной организации, если в этом браузере открывали учебную сессию. */
export function savedDemoOrg(): string | null {
  try {
    return localStorage.getItem(DEMO_ORG_KEY)
  } catch {
    return null
  }
}

/** Текст ошибки учебного входа для человека: 503 — стенд не подготовлен seed-командой. */
export function demoErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 404) return 'Учебный вход на этом стенде выключен.'
    if (e.status === 503) return 'Учебный стенд ещё не подготовлен. Попросите администратора выполнить seed-команду.'
    return e.message
  }
  return 'Не удалось открыть учебную сессию.'
}
