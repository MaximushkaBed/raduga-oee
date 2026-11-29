/**
 * Результат сравнения двух смен (экраны 02 и 16): предупреждение о разных изделиях и таблица показателей.
 * Штуки и время цикла разных изделий напрямую не сопоставимы — сравниваются доли.
 */
import type { Analysis } from '../../shared/types'
import { COMPARE_ROWS } from './rows'

/** Заголовок столбца — кнопка перехода на обзор этой смены. */
export function CompareTable({
  result,
  source,
  onOpen,
}: {
  result: [Analysis, Analysis]
  source: string
  onOpen: (shiftId: string) => void
}) {
  const sameProduct = result[0].context.product === result[1].context.product
  return (
    <>
      {!sameProduct && (
        <div className="alert alert-info small">
          Изделия разные ({result[0].context.product} и {result[1].context.product}): штуки и время цикла не сопоставимы
          напрямую, сравнивайте доли — выполнение, A, P, Q, OEE и минуты простоя.
        </div>
      )}
      <table className="table compact compare-table">
        <thead>
          <tr>
            <th>Показатель</th>
            {result.map((r) => (
              <th key={r.context.shift_id} className="num">
                <button type="button" className="link" onClick={() => onOpen(r.context.shift_id)}>
                  {r.context.machine} · {r.context.shift}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {COMPARE_ROWS.map(([lbl, get]) => (
            <tr key={lbl}>
              <td>{lbl}</td>
              {result.map((r) => (
                <td key={r.context.shift_id} className="num">
                  {get(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="footnote">Источник: {source}. Неизвестные значения показаны «—», а не нулём.</div>
    </>
  )
}
