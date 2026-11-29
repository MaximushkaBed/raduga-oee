/**
 * Раздел «Источники» — `/sources`: источники данных организации, история пакетов импорта и загрузка CSV.
 * Данные: `GET /sources`; импорт в два шага — `POST /imports/preview` (проверка; данные смен не меняются)
 * и `POST /imports/{batch}/commit` (явное принятие пакета).
 *
 * Правила: повтор тех же строк не удваивает данные (дубликаты видны в предпросмотре); пакет с ошибками
 * или без новых записей принять нельзя (`can_commit` решает сервер); блок импорта — только при
 * разрешении `sources.import`, но проверку прав всё равно делает сервер.
 */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, ApiError, orgUrl } from '../shared/api'
import { dateTime } from '../shared/format'
import { IconUpload } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'

interface SourceInfo {
  slug: string
  title: string
  kind: string
  batches: {
    id: string
    status: string
    created_at: string
    committed_at: string | null
    files: string[]
    new_records: number
  }[]
}

interface Report {
  files: { filename: string; schema: string; rows: number; sha256: string }[]
  counts: Record<string, { rows: number; new: number; duplicate: number; conflict: number }>
  errors: { filename: string | null; row: number | null; field: string | null; code: string }[]
  warnings: { shift: string; machine: string; code: string }[]
  shifts: { machine: string; shift: string; status: string; records: Record<string, number> }[]
  can_commit: boolean
  new_records: number
}

/**
 * Коды ошибок и предупреждений проверки пакета (`backend/app/ingestion.py`, `api.py`) → понятный текст.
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
function codeTitle(code: string): string {
  const [base, detail] = code.split(':', 2)
  const title = CODE_TITLES[base]
  if (!title) return `строка не прошла проверку (код ${code})`
  return detail ? `${title} (${detail})` : title
}

/** Список источников и форма импорта CSV. */
export function SourcesPage() {
  const { org, caps } = useSession()
  const list = useAsync(() => api.get<{ data: SourceInfo[] }>(orgUrl(org!, '/sources')), [org])
  const canImport = caps?.permissions['sources.import']?.any
  // Пока источник не выбран вручную — первый источник импорта CSV (kind = import), запасной — первый
  // в списке. `GET /sources` не упорядочен по виду: «первый» мог оказаться потоком со станка, и учебный
  // CSV ушёл бы туда. Жёсткое значение тоже нельзя — такого источника у организации может не быть.
  const [picked, setSource] = useState<string | null>(null)
  const sources = list.data?.data ?? []
  const source = picked ?? (sources.find((s) => s.kind === 'import') ?? sources[0])?.slug ?? ''
  const [files, setFiles] = useState<File[]>([])
  const [preview, setPreview] = useState<{ batch_id: string; report: Report } | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function doPreview() {
    setBusy(true)
    setMsg(null)
    const fd = new FormData()
    fd.append('source', source)
    files.forEach((f) => fd.append('files', f))
    try {
      setPreview(await api.post(orgUrl(org!, '/imports/preview'), fd))
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Ошибка проверки' })
    } finally {
      setBusy(false)
    }
  }

  async function doCommit() {
    if (!preview) return
    setBusy(true)
    try {
      const r = await api.post<{ report: Report }>(orgUrl(org!, `/imports/${preview.batch_id}/commit`))
      setMsg({ ok: true, text: `Принято новых записей: ${r.report.new_records}.` })
      setPreview(null)
      setFiles([])
      await list.reload(true)
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : 'Ошибка принятия пакета' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell crumbs={['Источники']}>
      <div className="page-head">
        <div>
          <h1>Источники</h1>
          <div className="subtitle">Загрузка CSV со станков: проверка, затем явное принятие пакета</div>
        </div>
      </div>
      {list.error && <ErrorBox error={list.error} />}
      {!list.data && !list.error && <Loading />}

      {canImport && (
        <section className="panel">
          <h2>Импорт файлов</h2>
          <p className="muted small">
            Семь типов файлов: shifts, states, cycles, messages, notes, quality, planned_breaks (UTF-8, запятая, время с
            +05:00). Повтор тех же строк не удваивает данные.
          </p>
          <div className="import-row">
            <label className="select">
              <span className="sr-only">Источник</span>
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                {list.data?.data.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="btn btn-ghost file-btn">
              <IconUpload width={16} height={16} /> Выбрать CSV
              <input
                type="file"
                accept=".csv,text/csv"
                multiple
                onChange={(e) => {
                  setFiles(Array.from(e.target.files ?? []))
                  setPreview(null)
                }}
              />
            </label>
            <span className="muted small">
              {files.length ? files.map((f) => f.name).join(', ') : 'файлы не выбраны'}
            </span>
            <button type="button" className="btn btn-primary" disabled={!files.length || busy} onClick={doPreview}>
              Проверить
            </button>
          </div>
          {msg && <div className={`alert ${msg.ok ? 'alert-ok' : 'alert-error'}`}>{msg.text}</div>}
          {preview && (
            <div className="preview">
              <h3>Предпросмотр пакета</h3>
              <table className="table compact">
                <thead>
                  <tr>
                    <th>Тип</th>
                    <th className="num">Строк</th>
                    <th className="num">Новых</th>
                    <th className="num">Повторов</th>
                    <th className="num">Конфликтов</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(preview.report.counts).map(([k, c]) => (
                    <tr key={k}>
                      <td>{k}</td>
                      <td className="num">{c.rows}</td>
                      <td className="num">{c.new}</td>
                      <td className="num">{c.duplicate}</td>
                      <td className="num">{c.conflict}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.report.shifts.length > 0 && (
                <p className="small">
                  Смены:{' '}
                  {preview.report.shifts
                    .map((s) => `${s.shift} (${s.machine}, ${s.status === 'new' ? 'новая' : 'дополнение'})`)
                    .join(', ')}
                </p>
              )}
              {preview.report.warnings.map((w, i) => (
                <div key={i} className="alert alert-warn small">
                  {w.shift} {w.machine}: {codeTitle(w.code)}
                </div>
              ))}
              {/* первые 20 ошибок: при битом файле их бывают сотни, а смысл виден по первым */}
              {preview.report.errors.slice(0, 20).map((er, i) => (
                <div key={i} className="alert alert-error small">
                  {er.filename ?? 'пакет'}
                  {er.row ? `, строка ${er.row}` : ''}
                  {er.field ? `, поле ${er.field}` : ''}: {codeTitle(er.code)}
                </div>
              ))}
              <div className="actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!preview.report.can_commit || busy || preview.report.new_records === 0}
                  onClick={doCommit}
                >
                  Принять пакет ({preview.report.new_records} новых записей)
                </button>
                <button type="button" className="btn btn-ghost" onClick={() => setPreview(null)}>
                  Отменить
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {list.data?.data.map((s) => (
        <section className="panel" key={s.slug}>
          <h2>
            <Link to={`/sources/${encodeURIComponent(s.slug)}`}>{s.title}</Link>
          </h2>
          <div className="muted small">
            {s.slug} · {s.kind === 'import' ? 'импорт CSV' : s.kind}
          </div>
          <table className="table compact">
            <thead>
              <tr>
                <th>Пакет</th>
                <th>Статус</th>
                <th>Создан</th>
                <th>Файлы</th>
                <th className="num">Новых записей</th>
              </tr>
            </thead>
            <tbody>
              {s.batches.map((b) => (
                <tr key={b.id}>
                  <td className="muted">{b.id.slice(0, 8)}</td>
                  <td>{b.status === 'committed' ? 'принят' : b.status === 'preview' ? 'проверка' : b.status}</td>
                  <td>{dateTime(b.created_at)}</td>
                  <td className="small">{b.files.join(', ')}</td>
                  <td className="num">{b.new_records ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </Shell>
  )
}
