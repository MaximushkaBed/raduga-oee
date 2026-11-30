import { useRef, useState } from 'react'
import { api, errorText, orgUrl, qs } from '../../shared/api'
import type { RawRecord } from '../../shared/types'

/** Состояние окна «Исходная запись»: `data` и `error` пусты, пока строка загружается. */
export interface RawRecordState {
  ev: string
  data?: RawRecord
  error?: string
}

/**
 * Исходная строка CSV для записи-доказательства («Открыть в источнике»): `GET /sources/{s}/records`
 * по схеме, id записи и смене. Окно открывается сразу с «Загрузка…», затем показывает строку или ошибку.
 */
export function useRawRecord(org: string, source: string, shift: string, machine: string) {
  const [raw, setRaw] = useState<RawRecordState | null>(null)
  // номер последнего открытия: ответ на прежний клик (или после «Закрыть») не должен подменить окно
  const seq = useRef(0)

  async function open(recordId: string, schema: string) {
    const id = ++seq.current
    setRaw({ ev: recordId })
    let next: RawRecordState
    try {
      const r = await api.get<{ data: RawRecord[] }>(
        orgUrl(org, `/sources/${source}/records${qs({ schema, record_id: recordId, shift, machine })}`),
      )
      // пустой ответ — запись не найдена; без этого окно навсегда осталось бы в «Загрузка…»
      next = r.data[0] ? { ev: recordId, data: r.data[0] } : { ev: recordId, error: 'Исходная запись не найдена.' }
    } catch (err) {
      next = { ev: recordId, error: errorText(err, 'Не удалось открыть запись.') }
    }
    if (id === seq.current) setRaw(next)
  }

  function close() {
    seq.current++
    setRaw(null)
  }

  return { raw, open, close }
}
