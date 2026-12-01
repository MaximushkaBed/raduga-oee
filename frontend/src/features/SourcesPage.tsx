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
import { api, errorText, orgUrl } from '../shared/api'
import { dateTime } from '../shared/format'
import { IconUpload } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'
import { codeTitle, type Report, type SourceInfo } from './source/importCodes'

/** Подписи статусов пакета; незнакомый статус показывается как есть. */
const BATCH_STATUS: Record<string, string> = { committed: 'принят', preview: 'ждёт подтверждения' }

/** Список источников и форма импорта CSV. */
export function SourcesPage() {
  const { org, caps } = useSession()
  const list = useAsync(() => api.get<{ data: SourceInfo[] }>(orgUrl(org!, '/sources')), [org])
  const canImport = caps?.permissions['sources.import']?.any
  // Сервер ставит данные кейса первыми среди импортов, если они есть у организации.
  const [picked, setSource] = useState<string | null>(null)
  const sources = list.data?.data ?? []
  const importable = sources.filter((s) => s.kind === 'import' || s.kind === 'showcase')
  const source =
    importable.find((s) => s.slug === picked)?.slug ??
    (importable.find((s) => s.kind === 'import') ?? importable[0])?.slug ??
    ''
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
      setMsg({ ok: false, text: errorText(e, 'Ошибка проверки') })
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
      setMsg({ ok: false, text: errorText(e, 'Ошибка принятия пакета') })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell crumbs={['Источники']}>
      <div className="page-head">
        <div>
          <h1>Источники</h1>
          <div className="subtitle">
            {canImport ? 'Проверка и приём файлов со станков' : 'Доступные источники и история загрузок'}
          </div>
        </div>
      </div>
      {list.error && <ErrorBox error={list.error} onRetry={() => void list.reload()} />}
      {!list.data && !list.error && <Loading />}

      {canImport && list.data && !source && <p className="state-box">Нет доступных источников для импорта CSV.</p>}
      {canImport && source && (
        <section className="panel">
          <h2>Импорт файлов</h2>
          <p className="muted small">
            Семь типов файлов: shifts, states, cycles, messages, notes, quality, planned_breaks (UTF-8, запятая, время с
            +05:00). Повтор тех же строк не удваивает данные.
          </p>
          <div className="import-row">
            <label className="select">
              <span className="sr-only">Источник</span>
              <select
                value={source}
                disabled={busy}
                onChange={(e) => {
                  setSource(e.target.value)
                  setPreview(null)
                  setMsg(null)
                }}
              >
                {importable.map((s) => (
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
                disabled={busy}
                onChange={(e) => {
                  setFiles(Array.from(e.target.files ?? []))
                  e.currentTarget.value = ''
                  setPreview(null)
                  setMsg(null)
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
          {msg && (
            <div role={msg.ok ? 'status' : 'alert'} className={`alert ${msg.ok ? 'alert-ok' : 'alert-error'}`}>
              {msg.text}
            </div>
          )}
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
          <table className="table compact batches">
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
              {s.batches.length === 0 && (
                <tr>
                  <td colSpan={5} className="muted">
                    Пакетов пока нет
                  </td>
                </tr>
              )}
              {s.batches.map((b) => (
                <tr key={b.id}>
                  <td className="muted">{b.id.slice(0, 8)}</td>
                  <td>{BATCH_STATUS[b.status] ?? b.status}</td>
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
