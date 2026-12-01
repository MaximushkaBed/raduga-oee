/**
 * Тестовые данные экрана 03 «События и остановка» в форме ответов API (`shared/types.ts`).
 * По мотивам остановки S01-D0 учебного набора: 09:40–10:10, сообщение станка о падении давления
 * и запись мастера об устранённой течи. Каждая фабрика принимает частичные переопределения.
 */
import type {
  Assessment,
  Decision,
  EventDetail,
  EventRow,
  Evidence,
  Proposal,
  RawRecord,
  ShiftSummary,
} from '../../shared/types'
import { at, state } from '../fixtures'

/** Готовое предложение ИИ «Поломка» по обоим свидетельствам. */
export function makeAssessment(overrides: Partial<Assessment> = {}): Assessment {
  return {
    id: 'as-1',
    status: 'proposed',
    category: 'failure',
    category_title: 'Поломка',
    explanation: 'Падение давления в контуре и устранённая течь указывают на поломку.',
    evidence_ids: ['ctl-101', 'note-7'],
    conflict: false,
    provider: 'demo',
    model: 'gpt-demo',
    served_model: 'gpt-demo-2026-10',
    prompt_version: 'stop-cause-v3',
    error: null,
    created_at: at('10:15:00'),
    finished_at: at('10:15:04'),
    stale: false,
    ...overrides,
  }
}

/** Анализ, который ещё выполняется: категории и объяснения пока нет. */
export const runningAssessment = (overrides: Partial<Assessment> = {}) =>
  makeAssessment({
    id: 'as-run',
    status: 'running',
    category: null,
    category_title: null,
    explanation: null,
    evidence_ids: [],
    served_model: null,
    finished_at: null,
    ...overrides,
  })

/** Сохранённое решение мастера (ревизия 1). */
export function makeDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec-1',
    revision: 1,
    category: 'failure',
    category_title: 'Поломка',
    comment: null,
    author: 'Мастер Иванов',
    created_at: at('10:20:00'),
    based_on_assessment_id: 'as-1',
    ...overrides,
  }
}

/** Сообщение станка в момент начала остановки. */
export function controllerMessage(overrides: Partial<Evidence> = {}): Evidence {
  return {
    origin: 'import',
    record_id: 'ctl-101',
    kind: 'controller_message',
    schema: 'controller_messages',
    time: at('09:40:07'),
    text: 'Зафиксировано падение давления в контуре',
    ...overrides,
  }
}

/** Запись журнала мастера об интервале остановки. */
export function masterNote(overrides: Partial<Evidence> = {}): Evidence {
  return {
    origin: 'import',
    record_id: 'note-7',
    kind: 'master_note',
    schema: 'master_notes',
    start: at('09:41:00'),
    end: at('10:10:00'),
    text: 'Устранили течь, после проверки запустились',
    revision: 1,
    ...overrides,
  }
}

/** Строка очереди событий. По умолчанию — S01-D0 на проверке, без анализа и решения. */
export function makeEventRow(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 'S01-D0',
    record_id: 'st-2',
    shift_id: 'shift-s01',
    shift: 'S01',
    machine: 'TPA-01',
    start: at('09:40:00'),
    end: at('10:10:00'),
    duration_seconds: 1800,
    review_status: 'pending',
    assessment: null,
    decision: null,
    ...overrides,
  }
}

/** Разбор остановки. Права по умолчанию — все: тесты прав отключают нужное явно. */
export function makeEventDetail(overrides: Partial<EventDetail> = {}): EventDetail {
  const row = makeEventRow(overrides)
  return {
    ...row,
    shift_start: at('08:00:00'),
    shift_end: at('16:00:00'),
    source: 'training-01',
    product: 'Крышка 38 мм',
    evidence: [controllerMessage(), masterNote()],
    states: [
      state('st-0', 'RUN', at('08:00:00'), at('08:50:00')),
      state('st-1', 'RUN', at('08:50:00'), at('09:40:00')),
      state('st-2', 'STOP', at('09:40:00'), at('10:10:00')),
      state('st-3', 'RUN', at('10:10:00'), at('16:00:00')),
    ],
    proposals: [],
    decision_history: row.decision ? [row.decision] : [],
    assessment_history: row.assessment ? [row.assessment] : [],
    version: 3,
    permissions: { propose: true, decide: true, ask_ai: true, raw_read: true },
    ...overrides,
  }
}

/**
 * Предложение оператора: «Поломка» со ссылкой на сообщение станка. Текст свидетельства — снимок
 * на момент подачи, как его хранит сервер.
 */
export function makeProposal(overrides: Partial<Proposal> = {}): Proposal {
  return {
    id: 'prop-1',
    category: 'failure',
    comment: 'Проверить давление в контуре.',
    evidence: [{ kind: 'controller_message', record_id: 'ctl-101', text: 'Зафиксировано падение давления в контуре' }],
    author: 'Дмитрий Соколов',
    created_at: at('10:12:00'),
    ...overrides,
  }
}

/** Исходная строка CSV сообщения станка. */
export function makeRawRecord(overrides: Partial<RawRecord> = {}): RawRecord {
  return {
    schema: 'controller_messages',
    record_key: 'ctl-101',
    filename: 'controller_messages.csv',
    row: 42,
    payload: { timestamp: '2026-11-01 09:40:07', machine: 'TPA-01', message: 'PRESSURE_DROP' },
    batch_id: '5f0c2a9e-1111-2222-3333-444455556666',
    ...overrides,
  }
}

/** Строка списка смен для перехода `/events` без `?shift=`. */
export function makeShiftSummary(overrides: Partial<ShiftSummary> = {}): ShiftSummary {
  return {
    id: 'shift-s01',
    external_id: 'S01',
    machine: 'TPA-01',
    product: 'Крышка 38 мм',
    source: 'training-01',
    start: at('08:00:00'),
    end: at('16:00:00'),
    date: '2026-11-01',
    complete: true,
    incomplete_reasons: [],
    good: 1368,
    target_good: 1500,
    fulfillment: 1368 / 1500,
    oee: 0.76,
    no_signal_seconds: 0,
    pending_events: 0,
    ...overrides,
  }
}
