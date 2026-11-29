/**
 * Панель сравнения двух смен на экране 02: исходные величины и полнота данных обеих смен
 * (`GET /shifts/{id}/analysis` для каждой). Таблица — та же, что в сводке руководителя (экран 16):
 * одна строка — один показатель, неизвестное — «—», у разных изделий сравниваются доли, а не штуки.
 */
import { api, orgUrl } from '../../shared/api'
import type { Analysis } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { ErrorBox, Loading } from '../common'
import { CompareTable } from '../compare/CompareTable'

export function ShiftComparePanel({
  org,
  ids,
  source,
  onOpen,
  onClose,
}: {
  org: string
  ids: [string, string]
  source: string
  onOpen: (shiftId: string) => void
  onClose: () => void
}) {
  const [a, b] = ids
  const pair = useAsync(
    () =>
      Promise.all([
        api.get<Analysis>(orgUrl(org, `/shifts/${a}/analysis`)),
        api.get<Analysis>(orgUrl(org, `/shifts/${b}/analysis`)),
      ]),
    [org, a, b],
  )
  return (
    <section className="panel" aria-label="Сравнение смен">
      <div className="panel-head">
        <h2>Сравнение смен</h2>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Скрыть
        </button>
      </div>
      {pair.error && <ErrorBox error={pair.error} onRetry={() => void pair.reload()} />}
      {!pair.data && !pair.error && <Loading />}
      {pair.data && <CompareTable result={pair.data} source={source} onOpen={onOpen} />}
    </section>
  )
}
