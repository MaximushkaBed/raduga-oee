/**
 * Экран 15 «Учебные разборы» — контракт `/api/v1/demo/sessions` и правила шагов без JSX.
 *
 * Тур идёт на личной копии выбранной смены: все запросы — через адрес сессии, рабочие идентификаторы
 * туда не попадают. Какой шаг текущий и можно ли его завершить, решает сервер; клиент только
 * показывает уже пройденные шаги и просит завершить текущий (docs/architecture/demo-s01.md).
 */
import { api } from '../../shared/api'
import type { CycleModes, Episode, Metrics } from '../../shared/types'

/** У каждого учебного примера свои материалы и правила завершения. */
export type TourKind = 's01' | 's10' | 'days21'
export type QualityScope = 'observed_cycles_only' | 'whole_shift'
export const DECISION_STEP = 3

/** Ответ `POST /demo/sessions` и `GET /demo/sessions/{id}`. */
export interface TourSession {
  id: string
  tour: TourKind
  dataset_version: string
  expires_at: string
  source_id: string
  shift_id: string | null
  event_id: string | null
  /** Номер текущего шага в выбранном туре. */
  current_step: number
  /** Число шагов, засчитанных сервером. */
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
  observed_good: number | null
  no_signal_seconds: number
  coverage: number | null
  signal_gap: { filename: string; row: number; payload: Record<string, string> } | null
  pending_events: number
  /** Более ранние версии API возвращали только итоговые показатели тура. */
  shortfall?: Metrics['shortfall']
  losses?: Metrics['losses']
  slowdown_episodes?: Omit<Episode, 'evidence_ids'>[]
  cycle_modes?: CycleModes | null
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
 * Открыть выбранный тур от имени сотрудника выбранной организации. Повторный вызов возобновляет
 * действующую копию; `restartFrom` явно заменяет её чистой (прежний ID перестаёт работать).
 */
export function startTour(organization: string | null, tour: TourKind, restartFrom?: string) {
  return api.post<TourSession>(BASE, {
    tour,
    ...(organization && { organization }),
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

/** Условия перехода и тело команды принадлежат тому шагу, который принимает ответ. */
type Answer = { revision: number | null; scope: QualityScope | null }
type Submission = { decision_revision?: number; quality_scope?: QualityScope }
type StepGuide = {
  title: string
  text: string
  next: string
  submission?: (answer: Answer) => Submission | null
}

const s01: Record<number, StepGuide> = {
  1: {
    title: 'Посмотрите итог смены',
    text: 'Сравните выпуск с заданием и посмотрите, сколько изделий потеряно на остановках, замедлениях и браке. Затем откройте записи о первой остановке.',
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
    submission: ({ revision }) => (revision === null ? null : { decision_revision: revision }),
  },
  4: {
    title: 'Проверьте результат',
    text: 'Решение сохранено как новая версия. Причина влияет на разбивку простоя по категориям, длительность остановки не меняется.',
    next: 'Завершить демонстрацию',
  },
}

const s10: Record<number, StepGuide> = {
  1: {
    title: 'Сравните выпуск и покрытие',
    text: 'Посмотрите, какую часть смены видит система и какие показатели доступны за это время.',
    next: 'К интервалу без связи',
  },
  2: {
    title: 'Проверьте источник',
    text: 'Найдите начало и конец потери связи в записи контроллера.',
    next: 'К свидетельствам',
  },
  3: {
    title: 'Проверьте полноту данных',
    text: 'Сопоставьте сообщение контроллера и запись мастера. Выберите, какие изделия вошли в сводку ОТК.',
    next: 'Завершить демонстрацию',
    submission: ({ scope }) => (scope === null ? null : { quality_scope: scope }),
  },
}

const days21: Record<number, StepGuide> = {
  1: {
    title: 'Проверьте задание',
    text: 'Посмотрите условия, в которых станок будет работать три недели.',
    next: 'Посмотреть ход смен',
  },
  2: {
    title: 'Изучите историю выпуска',
    text: 'Это смены, завершённые к моменту выпуска прогноза. Сравните последние значения с заданием.',
    next: 'Открыть прогноз',
  },
  3: {
    title: 'Посмотрите ожидаемый выпуск',
    text: 'Дата выпуска показывает, какие смены были известны. Факт целевой смены откроется на следующем шаге.',
    next: 'Открыть факт смены',
  },
  4: {
    title: 'Сравните прогноз с фактом',
    text: 'Проверьте, сколько годных изделий выпущено и попал ли результат в диапазон прогноза.',
    next: 'Завершить демонстрацию',
  },
}

export const TOURS = {
  days21: { title: '21 день работы станка', guide: days21 },
  s01: { title: 'Разбор смены S01', guide: s01 },
  s10: { title: 'Когда не хватает данных', guide: s10 },
} satisfies Record<TourKind, { title: string; guide: Record<number, StepGuide> }>
