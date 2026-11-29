/**
 * Тестовые данные раздела «Источники»: ответ `GET /sources` и отчёт проверки пакета
 * `POST /imports/preview` / `POST /imports/{batch}/commit` (форма — как у `ingestion.create_preview`).
 */

export interface TestBatch {
  id: string
  status: string
  created_at: string
  committed_at: string | null
  files: string[]
  new_records: number
}

export function makeBatch(overrides: Partial<TestBatch> = {}): TestBatch {
  return {
    id: 'b1c2d3e4-0000-4000-8000-000000000001',
    status: 'committed',
    created_at: '2026-11-20T10:00:00+05:00',
    committed_at: '2026-11-20T10:01:00+05:00',
    files: ['shifts.csv', 'cycles.csv'],
    new_records: 412,
    ...overrides,
  }
}

export function makeSource(
  overrides: Partial<{ slug: string; title: string; kind: string; batches: TestBatch[] }> = {},
) {
  // как в seed.py: учебный набор — источник импорта CSV
  return { slug: 'training-01', title: 'Учебный набор', kind: 'import', batches: [makeBatch()], ...overrides }
}

/** Поток со станка (HTTP) — источник другого вида, CSV в него не загружают (seed.py: stream-01). */
export const STREAM_SOURCE = makeSource({
  slug: 'stream-01',
  title: 'Поток со станка (HTTP)',
  kind: 'stream',
  batches: [],
})

/** Источник загрузки CSV, куда пользователь импортирует свои файлы. */
export const IMPORT_SOURCE = makeSource({ slug: 'plant-import', title: 'Импорт CSV цеха', kind: 'import', batches: [] })

type Counts = { rows: number; new: number; duplicate: number; conflict: number }

/** Отчёт проверки: по умолчанию — чистый пакет из двух файлов, который можно принять. */
export function makeReport(overrides: Partial<ReturnType<typeof baseReport>> = {}) {
  return { ...baseReport(), ...overrides }
}

function baseReport() {
  return {
    files: [
      { filename: 'shifts.csv', schema: 'shifts', rows: 1, sha256: 'a1' },
      { filename: 'cycles.csv', schema: 'cycles', rows: 120, sha256: 'b2' },
    ],
    counts: {
      shifts: { rows: 1, new: 1, duplicate: 0, conflict: 0 },
      cycles: { rows: 120, new: 118, duplicate: 2, conflict: 0 },
    } as Record<string, Counts>,
    errors: [] as { filename: string | null; row: number | null; field: string | null; code: string }[],
    warnings: [] as { shift: string; machine: string; code: string }[],
    shifts: [{ machine: 'TPA-01', shift: 'S11', status: 'new', records: { cycles: 118 } }] as {
      machine: string
      shift: string
      status: string
      records: Record<string, number>
    }[],
    can_commit: true,
    new_records: 119,
  }
}

/** CSV-файл для поля выбора файлов. */
export const csv = (name: string, text = 'id\n1\n') => new File([text], name, { type: 'text/csv' })
