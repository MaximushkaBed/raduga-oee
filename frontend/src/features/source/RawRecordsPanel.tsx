/**
 * Исходные строки одного типа файлов источника (`GET /sources/{source}/records?schema=…`), по кнопке.
 *
 * Сервер отдаёт строки только по станкам, на которые у пользователя есть `sources.raw.read`, и не больше
 * `RAW_LIMIT` за раз, поэтому число строк подписывается честно: «не меньше 5 000», если упёрлись в лимит,
 * и «в вашей области», если строк нет. Показываем первые строки — этого хватает, чтобы сверить файл
 * с тем, что пришло со станка; колонки — поля строки как в CSV.
 */
import { useState } from 'react'
import { api, ApiError, orgUrl, qs } from '../../shared/api'
import type { RawRecord } from '../../shared/types'
import { rowsLabel } from './sourceFiles'

/** Сколько строк показываем в таблице. */
const SHOWN = 20

export function RawRecordsPanel({ org, source, schema }: { org: string; source: string; schema: string }) {
  const [rows, setRows] = useState<RawRecord[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await api.get<{ data: RawRecord[] }>(
        orgUrl(org, `/sources/${encodeURIComponent(source)}/records${qs({ schema })}`),
      )
      setRows(r.data)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось загрузить записи.')
    } finally {
      setBusy(false)
    }
  }

  if (!rows)
    return (
      <div className="raw-open">
        <button type="button" className="btn btn-ghost" onClick={() => void load()} disabled={busy}>
          {busy ? 'Загрузка…' : 'Открыть записи'}
        </button>
        {error && (
          <span className="text-stop small" role="alert">
            {error}
          </span>
        )}
      </div>
    )

  if (rows.length === 0) return <p className="muted small">В вашей области доступа строк этого типа нет.</p>

  const columns = Array.from(new Set(rows.slice(0, SHOWN).flatMap((r) => Object.keys(r.payload))))
  return (
    <div className="raw-table">
      <div className="muted small">
        Строк в вашей области: {rowsLabel(rows.length)}
        {rows.length > SHOWN && ` · показаны первые ${SHOWN}`}
      </div>
      <div className="table-scroll">
        <table className="table compact">
          <thead>
            <tr>
              <th>Файл · строка</th>
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, SHOWN).map((r) => (
              <tr key={r.record_key + r.row}>
                <td className="muted">
                  {r.filename} · {r.row}
                </td>
                {columns.map((c) => (
                  <td key={c}>{r.payload[c] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
