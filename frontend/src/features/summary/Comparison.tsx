/**
 * Блок «Сравнение смен» экрана 16, раскрывается кнопкой «Сравнить смены» над таблицей: две любые
 * доступные смены (по дате), два `GET /shifts/{id}/analysis` параллельно. Выбранная пара сохраняется
 * в `?a=&b=`, чтобы «назад» со смены вернул сравнение.
 */
import { useState } from 'react'
import { api, errorText, orgUrl } from '../../shared/api'
import type { Analysis } from '../../shared/types'
import { canCompare, defaultComparePair, withComparePair } from './compare'
import { CompareTable } from '../compare/CompareTable'
import { ShiftSelect } from './ShiftSelect'
import { sortedOptions } from './view'
import type { Summary } from './types'

/**
 * По умолчанию — первые две смены дня (или из `?a=&b=`). Результат показывается только по кнопке;
 * смена выбора сбрасывает его, чтобы таблица не подписывала старые данные новыми названиями.
 */
export function Comparison({
  summary,
  org,
  source,
  search,
  setSearch,
  onOpen,
}: {
  summary: Summary
  org: string
  source: string
  search: URLSearchParams
  setSearch: (s: URLSearchParams, opts?: { replace?: boolean }) => void
  onOpen: (shiftId: string) => void
}) {
  const options = sortedOptions(summary.all_shifts)
  const [a, setA] = useState(() => defaultComparePair(summary, search.get('a'), search.get('b'))[0])
  const [b, setB] = useState(() => defaultComparePair(summary, search.get('a'), search.get('b'))[1])
  const [result, setResult] = useState<[Analysis, Analysis] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function compare() {
    setBusy(true)
    setErr(null)
    try {
      const [first, second] = await Promise.all([
        api.get<Analysis>(orgUrl(org, `/shifts/${a}/analysis`)),
        api.get<Analysis>(orgUrl(org, `/shifts/${b}/analysis`)),
      ])
      setResult([first, second])
      setSearch(withComparePair(search, a, b), { replace: true })
    } catch (e) {
      setErr(errorText(e, 'Не удалось сравнить.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="summary-compare" aria-labelledby="summary-compare">
      <h3 id="summary-compare">Сравнение смен</h3>
      <p className="muted">Выберите две смены любых дней, чтобы сравнить выпуск, OEE и остановки.</p>
      <div className="import-row">
        <ShiftSelect
          label="Первая смена"
          value={a}
          options={options}
          onChange={(v) => {
            setA(v)
            setResult(null)
          }}
        />
        <ShiftSelect
          label="Вторая смена"
          value={b}
          options={options}
          onChange={(v) => {
            setB(v)
            setResult(null)
          }}
        />
        <button type="button" className="btn btn-primary" onClick={compare} disabled={busy || !canCompare(a, b)}>
          {busy ? 'Сравнение…' : 'Сравнить'}
        </button>
      </div>
      {a === b && <p className="muted small">Выберите две разные смены.</p>}
      {err && <div className="alert alert-error">{err}</div>}
      {result && <CompareTable result={result} source={source} onOpen={onOpen} />}
    </section>
  )
}
