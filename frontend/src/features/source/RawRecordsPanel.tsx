/**
 * Исходные строки одного принятого файла (`GET /sources/{source}/records?batch_id&schema&filename&limit`),
 * по кнопке и страницами по курсору («Показать ещё»).
 *
 * Сервер отдаёт строки только по станкам, на которые у пользователя есть `sources.raw.read`; сколько их,
 * уже известно из карточки (`readable_records`). Колонки — поля строки как в CSV: так файл легко сверить
 * с тем, что пришло со станка.
 */
import { useState } from 'react'
import { api, ApiError, orgUrl, qs } from '../../shared/api'
import { int } from '../../shared/format'
import type { RawRecord } from '../../shared/types'
import type { ImportedFile } from './sourceFiles'

/** Строк на странице. */
export const PAGE = 20

export function RawRecordsPanel({ org, source, file }: { org: string; source: string; file: ImportedFile }) {
  const [rows, setRows] = useState<RawRecord[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async (after: string | null) => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.get<{ data: RawRecord[]; next_cursor: string | null }>(
        orgUrl(
          org,
          `/sources/${encodeURIComponent(source)}/records${qs({
            batch_id: file.batch_id,
            schema: file.schema_type,
            filename: file.filename,
            limit: String(PAGE),
            cursor: after,
          })}`,
        ),
      )
      setRows((prev) => [...(after ? (prev ?? []) : []), ...r.data])
      setCursor(r.next_cursor)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось загрузить записи.')
    } finally {
      setBusy(false)
    }
  }

  const errorLine = error && (
    <span className="text-stop small" role="alert">
      {error}
    </span>
  )

  if (!rows)
    return (
      <div className="raw-open">
        <button type="button" className="btn btn-ghost" onClick={() => void load(null)} disabled={busy}>
          {busy ? 'Загрузка…' : `Открыть записи ${file.filename}`}
        </button>
        {errorLine}
      </div>
    )

  if (rows.length === 0) return <p className="muted small">В вашей области доступа строк этого файла нет.</p>

  const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r.payload))))
  return (
    <div className="raw-table">
      <div className="muted small">
        {file.filename}: показано {int(rows.length)}
        {file.readable_records != null && ` из ${int(file.readable_records)}`}
      </div>
      <div className="table-scroll">
        <table className="table compact">
          <thead>
            <tr>
              <th>Строка</th>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.record_key + r.row}>
                <td className="muted">{r.row}</td>
                {columns.map((c) => (
                  <td key={c}>{r.payload[c] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cursor && (
        <button type="button" className="btn btn-ghost" onClick={() => void load(cursor)} disabled={busy}>
          {busy ? 'Загрузка…' : 'Показать ещё'}
        </button>
      )}
      {errorLine}
    </div>
  )
}
