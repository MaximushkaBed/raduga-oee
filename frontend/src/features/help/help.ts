/**
 * Экран 14 «Помощь» — типы ответов `GET /api/v1/help/articles[/{slug}]` и правила без JSX.
 * Каталог общий для всех организаций и не содержит производственных данных; переход к действию
 * проходит обычную проверку прав (docs/architecture/README.md, раздел о справке).
 */

import type { TourKind } from '../tour/tour'

/** Переход из статьи к экрану; `roles` — названия ролей с правом `permission` (из матрицы сервера). */
export interface RelatedAction {
  title: string
  path: string
  permission: string
  roles: string[]
}

/** Строка каталога: без текста статьи. */
export interface ArticleSummary {
  id: string
  slug: string
  version: number
  updated_at: string
  language: string
  type: 'article' | 'demo'
  title: string
  summary: string
}

export interface Article extends ArticleSummary {
  content: string[]
  related_actions: RelatedAction[]
}

export interface ArticleList {
  data: ArticleSummary[]
  total: number
}

/** Пауза перед поиском: запрос уходит, когда пользователь перестал печатать. */
export const SEARCH_DELAY_MS = 300

/** Предел длины запроса — тот же, что проверяет сервер (иначе 422). */
export const QUERY_MAX = 200

/**
 * Путь действия пришёл с сервера, поэтому переходим только внутри приложения: `//host` и `https://…`
 * роутер понял бы как внешний адрес.
 */
export const isAppPath = (path: string) => /^\/(?!\/)/.test(path)

/**
 * Учебные демонстрации из ТЗ (spec/docs/help_and_demo.md). `tour` — ключ тура, который ведёт сервер
 * (`/api/v1/demo/sessions`, docs/architecture/demo-s01.md). `to` — готовый пример без пошагового тура:
 * стенд сам запускает сценарий на 21 день (`seed scenario`), и карточка ведёт на его прогноз.
 * Карточка без того и другого неактивна с пометкой «скоро» — заглушка не выдаётся за работающий тур.
 */
export const DEMOS: { title: string; text: string; steps?: number; tour?: TourKind; to?: string }[] = [
  { title: 'Разбор смены S01', text: 'План, потери и решение мастера', steps: 4, tour: 's01' },
  { title: 'Когда не хватает данных', text: 'S10: 100 минут без связи', steps: 3, tour: 's10' },
  { title: '21 день работы станка', text: 'Пример сценария уже идёт: прогноз и проверка по факту', to: '/forecasts' },
]
