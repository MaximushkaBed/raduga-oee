/**
 * Раздел «Источники» без JSX: типы ответов импорта и коды проверки пакета → понятный человеку текст.
 * Сами коды и правила проверки — на сервере (`backend/app/sources/`).
 */

/** Источник из `GET /sources` с историей пакетов импорта. */
export interface SourceInfo {
  slug: string
  title: string
  kind: string
  batches: {
    id: string
    status: string
    created_at: string
    committed_at: string | null
    files: string[]
    /** `null` — в отчёте пакета нет числа (старый или незавершённый отчёт). */
    new_records: number | null
  }[]
}

/** Отчёт проверки пакета: `POST /imports/preview` и `POST /imports/{batch}/commit`. */
export interface Report {
  files: { filename: string; schema: string; rows: number; sha256: string }[]
  counts: Record<string, { rows: number; new: number; duplicate: number; conflict: number }>
  errors: { filename: string | null; row: number | null; field: string | null; code: string }[]
  warnings: { shift: string; machine: string; code: string }[]
  shifts: { machine: string; shift: string; status: string; records: Record<string, number> }[]
  can_commit: boolean
  new_records: number
}

/**
 * Коды ошибок и предупреждений проверки пакета (`backend/app/sources/ingestion.py`, `parser.py`) → понятный текст.
 * Код с суффиксом после двоеточия (`state_overlap:S01`) ищется по части до двоеточия, суффикс — уточнение.
 */
const CODE_TITLES: Record<string, string> = {
  no_signal: 'есть интервалы без связи (данные неполные)',
  cycles_quality_mismatch: 'сумма выпуска по циклам не совпадает со сводкой качества',
  conflict_existing_key: 'запись с тем же ключом уже есть с другим содержимым',
  conflict_in_batch: 'в пакете две разные строки с одним ключом',
  unknown_header: 'неизвестный набор колонок',
  unknown_machine: 'станка нет в каталоге организации',
  unknown_shift: 'смена не найдена ни в пакете, ни в источнике',
  invalid_datetime: 'время без смещения или в неверном формате',
  machine_outside_scope: 'станок вне вашей области импорта',
  shift_already_imported:
    'смена уже принята: дописывать в неё нельзя, загрузите обновлённые данные отдельным источником',
  missing_states: 'для новой смены нет файла состояний (states)',
  missing_quality: 'для новой смены нет сводки качества (quality)',
  missing_cycles: 'для новой смены нет файла циклов (cycles)',
  outside_shift_window: 'интервал состояния выходит за границы смены',
  state_overlap: 'интервалы состояний пересекаются',
  required: 'обязательное поле не заполнено',
  invalid_number: 'ожидается число',
  invalid_value: 'недопустимое значение',
  must_be_positive: 'значение должно быть больше нуля',
  must_be_non_negative: 'значение не может быть отрицательным',
  unknown_state: 'неизвестное состояние (допустимы RUN, STOP, BREAK, NO_SIGNAL)',
  unknown_scope: 'неизвестная область сводки качества',
  rejected_exceeds_produced: 'брака больше, чем произведено',
  end_not_after_start: 'конец интервала не позже начала',
  encoding_not_utf8: 'файл не в кодировке UTF-8',
  empty_file: 'файл пустой',
  column_count: 'число значений в строке не совпадает с заголовком',
}

/** Текст для кода проверки. Неизвестный код не теряется: показывается после общей фразы. */
export function codeTitle(code: string): string {
  const [base, detail] = code.split(':', 2)
  const title = CODE_TITLES[base]
  if (!title) return `строка не прошла проверку (код ${code})`
  return detail ? `${title} (${detail})` : title
}
