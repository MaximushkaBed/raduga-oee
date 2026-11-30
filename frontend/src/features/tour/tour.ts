/**
 * Экран 15 «Учебный разбор S01» — контракт `/api/v1/demo/sessions` и правила шагов без JSX.
 *
 * Тур идёт на личной копии учебной S01: все запросы — через адрес сессии, рабочие идентификаторы
 * туда не попадают. Какой шаг текущий и можно ли его завершить, решает сервер; клиент только
 * показывает уже пройденные шаги и просит завершить текущий (docs/architecture/demo-s01.md).
 */
import { api } from '../../shared/api'

/** Номера шагов: 1 — обзор, 2 — источники, 3 — решение мастера, 4 — результат. */
export const STEP_COUNT = 4
export const DECISION_STEP = 3

/** Ответ `POST /demo/sessions` и `GET /demo/sessions/{id}`. */
export interface TourSession {
  id: string
  tour: 's01'
  dataset_version: string
  expires_at: string
  source_id: string
  shift_id: string
  event_id: string
  /** 1…4: шаг, который сейчас нужно пройти */
  current_step: number
  /** 0…4: сколько шагов уже засчитано */
  completed_steps: number
  steps: string[]
  completed: boolean
  /** на шаге решения — только после сохранённого решения */
  can_complete_step: boolean
}

/** `GET …/workspace/shifts/{id}/analysis` — показатели личной копии, посчитанные сервером. */
export interface TourOverview {
  shift_id: string
  machine: string
  good: number | null
  target_good: number
  stop_seconds: number | null
  oee: number | null
  incomplete_reasons: string[]
  pending_events: number
}

/** `POST …/exit`: куда вернуть сотрудника; рабочую смену сервер проверяет заново. */
export interface ReturnContext {
  screen: 'help' | 'shift' | 'organizations'
  organization: string | null
  shift_id: string | null
}

const BASE = '/api/v1/demo/sessions'

/** Адрес внутри учебной сессии: `/api/v1/demo/sessions/{id}{path}`. */
export const tourUrl = (id: string, path = '') => `${BASE}/${encodeURIComponent(id)}${path}`

/** Адрес экрана шага. */
export const stepPath = (id: string, step: number) => `/demo/sessions/${encodeURIComponent(id)}/steps/${step}`

/**
 * Открыть тур S01 от имени сотрудника выбранной организации. Повторный вызов возобновляет
 * действующую копию; `restartFrom` явно заменяет её чистой (прежний ID перестаёт работать).
 */
export function startTour(organization: string, restartFrom?: string) {
  return api.post<TourSession>(BASE, {
    tour: 's01',
    organization,
    ...(restartFrom ? { restart_from: restartFrom } : {}),
  })
}

/**
 * Шаг из адреса: число от 1 до текущего шага сессии. Будущий шаг открыть нельзя — сервер его ещё
 * не засчитал; незнакомое значение ведёт на текущий шаг.
 */
export function visibleStep(raw: string | undefined, session: TourSession): number | null {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= session.current_step ? n : null
}

/** Тело завершения шага: на шаге решения сервер сверяет версию, которую видел пользователь. */
export function completeBody(step: number, decisionRevision: number | null) {
  return step === DECISION_STEP && decisionRevision !== null ? { decision_revision: decisionRevision } : undefined
}

/** Подсказки направляющей панели по шагам (spec/docs/screens_and_copy.md, экран 15). */
export const STEP_GUIDE: Record<number, { title: string; text: string; next: string }> = {
  1: {
    title: 'Посмотрите итог смены',
    text: 'Годные изделия против задания, простой и OEE учебной смены. Числа считает сервер по копии учебных данных.',
    next: 'К источникам',
  },
  2: {
    title: 'Прочитайте обе записи',
    text: 'Сообщение станка и запись мастера относятся к одной остановке. Сравните время и текст.',
    next: 'К решению',
  },
  3: {
    title: 'Подтвердите причину',
    text: 'Сопоставьте сообщение станка с записью мастера и сохраните решение.',
    next: 'Показать результат',
  },
  4: {
    title: 'Проверьте результат',
    text: 'Решение сохранено как новая версия. Причина влияет на разбивку простоя по категориям, длительность остановки не меняется.',
    next: 'Завершить демонстрацию',
  },
}
