/** Выгрузка снимка смены с сохранением серверной ошибки в текущем экране. */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import type { Analysis } from '../../shared/types'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

export function AccountingDownload({ context }: { context: Analysis['context'] }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function download() {
    setBusy(true)
    setError('')
    try {
      const blob = await api.file(
        orgUrl(context.organization, `/shifts/${encodeURIComponent(context.shift_id)}/accounting.xlsx`),
        XLSX,
      )
      const url = URL.createObjectURL(blob)
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = `Смена ${context.shift}.xlsx`
        link.click()
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (e) {
      setError(errorText(e, 'Не удалось скачать сменный итог.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      <button type="button" className="btn" onClick={download} disabled={busy}>
        {busy ? 'Готовим файл…' : 'Скачать XLSX'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
