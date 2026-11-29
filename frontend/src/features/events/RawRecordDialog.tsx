/**
 * Окно «Исходная запись»: строка CSV, из которой импортировано свидетельство, с файлом, номером
 * строки и пакетом импорта — чтобы мастер мог сверить вывод с источником (ADR-0003: факты не меняются).
 */
import type { RawRecordState } from './useRawRecord'

/** Показывает загрузку, ошибку или поля исходной строки. */
export function RawRecordDialog({ raw, onClose }: { raw: RawRecordState; onClose: () => void }) {
  return (
    <div className="raw" role="dialog" aria-label="Исходная запись">
      <div className="raw-head">
        <b>Исходная запись {raw.ev}</b>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Закрыть
        </button>
      </div>
      {raw.error && <div className="alert alert-error">{raw.error}</div>}
      {raw.data && (
        <>
          <div className="muted small">
            Файл {raw.data.filename}, строка {raw.data.row} · пакет импорта {raw.data.batch_id.slice(0, 8)}
          </div>
          <table className="table compact">
            <tbody>
              {Object.entries(raw.data.payload).map(([k, v]) => (
                <tr key={k}>
                  <th>{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {!raw.data && !raw.error && <div className="muted">Загрузка…</div>}
    </div>
  )
}
