/**
 * Тестовые данные экрана 04 «Замедление цикла» — ответ `GET /shifts/{id}/episodes/{N}`.
 * По мотивам первого эпизода смены S01 (screens_and_copy.md): 08:43:30–09:23:30, 60 циклов
 * по 40 с вместо 30 с, «1 из 4». Каждая фабрика принимает частичные переопределения.
 */
import type { EpisodeDetail, EpisodeEvidence } from '../../features/episode/types'
import { at, cycleRun } from '../fixtures'

/** Наблюдение сотрудника, добавленное в системе (версионируется, своё можно править). */
export function userNote(overrides: Partial<EpisodeEvidence> = {}): EpisodeEvidence {
  return {
    origin: 'user',
    record_id: 'note-u1',
    note_id: 'n-1',
    revision: 1,
    kind: 'master_note',
    schema: 'notes',
    start: at('08:43:30'),
    end: at('09:23:30'),
    text: 'Форма перегрелась, цикл увеличили вручную',
    author: 'Оператор Петрова',
    created_at: at('09:30:00'),
    editable: true,
    ...overrides,
  }
}

/** Сообщение станка из импорта — его нельзя править, только читать. */
export function episodeControllerMessage(overrides: Partial<EpisodeEvidence> = {}): EpisodeEvidence {
  return {
    origin: 'import',
    record_id: 'ctl-55',
    kind: 'controller_message',
    schema: 'controller_messages',
    time: at('08:44:02'),
    text: 'Температура формы выше нормы',
    ...overrides,
  }
}

export function makeEpisodeDetail(overrides: Partial<EpisodeDetail> = {}): EpisodeDetail {
  const cycles = cycleRun(88, at('08:44:10'), 60, 40)
  return {
    context: {
      shift_id: 'shift-s01',
      shift: 'S01',
      machine: 'TPA-01',
      product: 'Крышка 38 мм',
      active_cavities: 2,
      ideal_cycle_s: 30,
      date: '2026-11-01',
      source: 'training-01',
      source_title: 'Учебный набор',
      shift_start: at('08:00:00'),
      shift_end: at('16:00:00'),
    },
    episode: {
      index: 1,
      start: at('08:43:30'),
      end: at('09:23:30'),
      first_cycle_no: 88,
      last_cycle_no: 147,
      cycles: 60,
      produced: 120,
      avg_duration_s: 40,
      ideal_cycle_s: 30,
      loss_seconds: 600,
      loss_units: 40,
    },
    total: 4,
    prev: null,
    next: 2,
    method: 'Эпизод — не меньше 10 циклов подряд дольше идеального на 20%.',
    cycles,
    window: { start: at('08:33:30'), end: at('09:33:30') },
    window_cycles: [...cycleRun(70, at('08:33:40'), 15, 30), ...cycles],
    evidence: [],
    permissions: { notes_create: true, raw_read: true },
    ...overrides,
  }
}
