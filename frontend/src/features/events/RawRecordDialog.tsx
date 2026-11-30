/**
 * Оригинал свидетельства: реквизиты CSV или порядок и время доставки из потока (ADR-0003).
 */
import { dateTime } from '../../shared/format'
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
            {raw.data.batch_id != null ? (
              <>
                Файл {raw.data.filename}, строка {raw.data.row} · пакет импорта {raw.data.batch_id.slice(0, 8)}
              </>
            ) : (
              <>
                Потоковая запись{raw.data.seq != null && ` № ${raw.data.seq}`}
                <div>
                  {raw.data.ingested_at ? (
                    <>
                      Принято сервером <time dateTime={raw.data.ingested_at}>{dateTime(raw.data.ingested_at)}</time>
                    </>
                  ) : (
                    'Время приёма неизвестно'
                  )}
                </div>
                {raw.data.available_at && raw.data.available_at !== raw.data.ingested_at && (
                  <div>
                    Доступно с <time dateTime={raw.data.available_at}>{dateTime(raw.data.available_at)}</time>
                  </div>
                )}
              </>
            )}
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
