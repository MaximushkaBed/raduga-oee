/**
 * Правила экрана 04 без JSX: тела запросов наблюдений (`POST /notes`, `POST /notes/{id}/revisions`),
 * перевод времени из поля формы в ISO, подписи записей и таблицы циклов.
 *
 * Наблюдения версионируются (ADR-0006): своё можно изменить только новой версией с `expected_revision`,
 * чужое — нельзя; исходные данные станка не меняются (ADR-0003).
 */
import { time, timeSec } from '../../shared/format'
import type { CycleRow } from '../charts'
import type { EpisodeEvidence } from './types'

/** Сколько циклов эпизода показывать в таблице до «Показать все». */
export const SHOWN = 6

/** Время с секундами — так контроллер передаёт завершение цикла. */
export const hms = (iso: string) => timeSec(iso)

/**
 * Время из поля `<input type="time">` (ЧЧ:ММ или ЧЧ:ММ:СС) на дату смены → ISO с местным смещением
 * Алматы. Смещение фиксированное: перехода на летнее время в поясе нет.
 */
export function toIso(day: string, hhmmss: string): string {
  const t = hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss
  return `${day}T${t}+05:00`
}

/** Тело `POST /notes`: интервал проверяет сервер (он должен лежать внутри смены). */
export interface NoteRequest {
  shift_id: string
  start: string
  end: string
  comment: string
}

/** Собирает новое наблюдение об интервале на дату смены `day`. */
export function buildNoteRequest(
  shiftId: string,
  day: string,
  start: string,
  end: string,
  comment: string,
): NoteRequest {
  return { shift_id: shiftId, start: toIso(day, start), end: toIso(day, end), comment }
}

/** Тело `POST /notes/{id}/revisions`; `expected_revision` — защита от перезаписи параллельной правки (409). */
export function buildRevisionRequest(
  comment: string,
  expectedRevision: number | undefined,
): { comment: string; expected_revision: number | undefined } {
  return { comment, expected_revision: expectedRevision }
}

/** Новую версию можно сохранить, только если текст непустой и действительно изменился. */
export function canSaveRevision(text: string, original: string, saving: boolean): boolean {
  return !saving && !!text.trim() && text !== original
}

/** Автор записи: станок, сотрудник (наблюдение добавлено в системе) или журнал мастера из импорта. */
export function episodeEvidenceAuthor(r: EpisodeEvidence): string {
  return r.kind === 'controller_message'
    ? 'Станок'
    : r.origin === 'user'
      ? (r.author ?? 'Сотрудник')
      : 'Мастер (журнал)'
}

/** Время записи: момент сообщения станка или интервал записи. */
export function episodeEvidenceWhen(r: EpisodeEvidence): string {
  return r.time ? timeSec(r.time) : `${time(r.start!)}–${time(r.end!)}`
}

/** «1 гнездо» / «2 гнезда» / «5 гнезд» для чипа контекста смены — по правилам русского склонения. */
export function cavitiesLabel(n: number): string {
  const mod10 = n % 10
  const mod100 = n % 100
  const ending = mod100 >= 11 && mod100 <= 14 ? '' : mod10 === 1 ? 'о' : mod10 >= 2 && mod10 <= 4 ? 'а' : ''
  return `${n} гнезд${ending}`
}

/** Строки таблицы циклов: первые `SHOWN` или все. */
export function visibleCycles(cycles: CycleRow[], showAll: boolean): CycleRow[] {
  return showAll ? cycles : cycles.slice(0, SHOWN)
}
