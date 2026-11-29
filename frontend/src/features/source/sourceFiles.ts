/**
 * Карточка источника (экран 08) — правила без JSX: типы файлов CSV и их группировка.
 *
 * Участник присылает семь типов файлов (spec/docs/sources_and_decisions.md): смены, состояния, циклы,
 * сообщения станка, заметки мастера, сводка качества и плановые перерывы. Тип файла сервер определяет
 * по заголовку при проверке; в списке пакетов (`GET /sources`) остаются только имена файлов, поэтому
 * здесь тип берётся из имени (`cycles.csv` → cycles). Файл с непривычным именем не теряется —
 * он попадает в группу «Другие файлы».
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

/** Сервер отдаёт не больше стольких исходных строк за раз (`RAW_RECORDS_LIMIT` в sources/routes.py). */
export const RAW_LIMIT = 5000

export interface SourceBatch {
  id: string
  status: string
  created_at: string
  committed_at: string | null
  files: string[]
  new_records: number | null
}

export interface FileGroup {
  schema: string | null
  title: string
  files: { filename: string; batchId: string; committedAt: string }[]
}

/** Тип схемы по имени файла: `S01/cycles.csv` → `cycles`; незнакомое имя — `null`. */
export function schemaOf(filename: string): string | null {
  const base = filename
    .split(/[\\/]/)
    .pop()!
    .toLowerCase()
    .replace(/\.csv$/, '')
  return SCHEMAS.find((s) => s.schema === base)?.schema ?? null
}

/**
 * Файлы принятых пакетов, сгруппированные по типу схемы в порядке `SCHEMAS`. Непринятые пакеты
 * (предпросмотр, отклонённые) не считаются: их строки в данные не попали.
 */
export function groupFiles(batches: SourceBatch[]): FileGroup[] {
  const groups = new Map<string | null, FileGroup>()
  for (const s of SCHEMAS) groups.set(s.schema, { schema: s.schema, title: s.title, files: [] })
  groups.set(null, { schema: null, title: 'Другие файлы', files: [] })
  for (const b of batches) {
    if (b.status !== 'committed' || !b.committed_at) continue
    for (const filename of b.files)
      groups.get(schemaOf(filename))!.files.push({ filename, batchId: b.id, committedAt: b.committed_at })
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

/** Число строк из ответа с лимитом: ровно лимит — значит, их может быть больше. */
export function rowsLabel(n: number): string {
  return n >= RAW_LIMIT ? `не меньше ${int(RAW_LIMIT)}` : int(n)
}
