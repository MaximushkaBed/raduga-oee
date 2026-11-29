/**
 * Карточка источника (экран 08) — типы ответа `GET /sources/{source}` и правила без JSX.
 *
 * Состав, счётчики и предупреждения считает сервер в одном снимке и в пределах прав пользователя
 * (docs/architecture/data-ingestion.md, «Карточка источника»): тип файла — по заголовку CSV
 * (`schema_type`), число строк — только с `sources.raw.read`, смены и потеря связи — только
 * с `production.read`. `null` в ответе значит «нет права», а не ноль — так и показываем.
 */
import { int } from '../../shared/format'

/** Семь типов схем в порядке, как их читает человек: сначала смены, потом то, что внутри смены. */
export const SCHEMAS: { schema: string; title: string }[] = [
  { schema: 'shifts', title: 'Смены' },
  { schema: 'states', title: 'Состояния станка' },
  { schema: 'cycles', title: 'Циклы' },
  { schema: 'messages', title: 'Сообщения станка' },
  { schema: 'notes', title: 'Заметки мастера' },
  { schema: 'quality', title: 'Сводка качества' },
  { schema: 'planned_breaks', title: 'Плановые перерывы' },
]

export interface ImportedFile {
  batch_id: string
  schema_type: string
  filename: string
  /** строк этого файла в вашей области; `null` — нет права читать строки */
  readable_records: number | null
}

export interface SignalWarning {
  shift_id: string
  shift: string
  machine: string
  no_signal_seconds: number
  /** доля планового времени с известным состоянием; у идущей смены — `null` */
  coverage: number | null
  quality_scope: string | null
  intervals: { start: string; end: string; open: boolean }[]
}

/** Ответ `GET /sources/{source}`. */
export interface SourceDetail {
  slug: string
  title: string
  kind: string
  files: ImportedFile[]
  /** повторы по отчётам принятых пакетов; `null` — общего проверенного числа показать нельзя */
  duplicate_records: number | null
  /** строки по типам в вашей области; `null` — нет права, `{}` — доступных строк нет */
  records_by_schema: Record<string, number> | null
  /** смены и потеря связи; `null` — нет права на производственные данные */
  production: { shift_count: number; machine_count: number; signal_warnings: SignalWarning[] } | null
}

export interface FileGroup {
  schema: string | null
  title: string
  files: ImportedFile[]
}

/** Файлы по типу схемы в порядке `SCHEMAS`; незнакомый тип не теряется — «Другие файлы». */
export function groupFiles(files: ImportedFile[]): FileGroup[] {
  const groups = new Map<string | null, FileGroup>()
  for (const s of SCHEMAS) groups.set(s.schema, { schema: s.schema, title: s.title, files: [] })
  groups.set(null, { schema: null, title: 'Другие файлы', files: [] })
  for (const f of files) {
    const known = SCHEMAS.some((s) => s.schema === f.schema_type)
    groups.get(known ? f.schema_type : null)!.files.push(f)
  }
  return Array.from(groups.values()).filter((g) => g.files.length > 0)
}

/** Подпись вида источника. */
export function kindTitle(kind: string): string {
  return kind === 'import'
    ? 'Импорт CSV'
    : kind === 'stream'
      ? 'Поток со станка'
      : kind === 'replay'
        ? 'Воспроизведение'
        : kind
}

/** «Повторные записи»: ноль — «не обнаружены», `null` — не показываем вовсе (числа нет). */
export function duplicatesText(n: number | null): string | null {
  if (n == null) return null
  return n === 0 ? 'Повторные записи: не обнаружены' : `Повторные записи: ${int(n)} (не добавлены второй раз)`
}

/** Область сводки ОТК неполной смены человеческими словами. */
export function qualityScopeText(scope: string | null): string | null {
  if (!scope || scope === 'whole_shift') return null
  return 'сводка качества — только по зарегистрированным циклам'
}

/** Форма слова «файл» после числа. */
export function filesWord(n: number): string {
  const d10 = n % 10
  const d100 = n % 100
  if (d10 === 1 && d100 !== 11) return 'файл'
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return 'файла'
  return 'файлов'
}
