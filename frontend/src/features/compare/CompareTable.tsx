/**
 * Результат сравнения смен (экран 02 — от двух до четырёх, экран 16 — две): предупреждение о разных изделиях
 * и таблица показателей. Штуки и время цикла разных изделий напрямую не сопоставимы — сравниваются доли.
 * У второй и следующих смен рядом со значением — изменение к первой (`delta.ts`): стрелка и текст,
 * а не только цвет, чтобы «лучше / хуже» читалось и без различения цветов.
 */
import type { Analysis } from '../../shared/types'
import { compareDelta } from './delta'
import { COMPARE_ROWS } from './rows'

/** Заголовок столбца — кнопка перехода на обзор этой смены. */
export function CompareTable({
  result,
  source,
  onOpen,
}: {
  result: Analysis[]
  source: string
  onOpen: (shiftId: string) => void
}) {
  const base = result[0]
  const products = Array.from(new Set(result.map((r) => r.context.product)))
  return (
    <>
      {products.length > 1 && (
        <div className="alert alert-info small">
          Изделия разные ({products.length === 2 ? products.join(' и ') : products.join(', ')}): штуки и время цикла не
          сопоставимы напрямую, сравнивайте доли — выполнение, A, P, Q, OEE и минуты простоя.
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
              {result.map((r, i) => (
                <td key={r.context.shift_id} className="num">
                  {get(r)}
                  {i > 0 && <DeltaNote label={lbl} base={base} other={r} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="footnote">
        Источник: {source}. Неизвестные значения показаны «—», а не нулём.
        {result.length > 1 &&
          ` В скобках — изменение к первой смене (${base.context.machine} · ${base.context.shift}): зелёным — к лучшему, красным — к худшему.`}
      </div>
    </>
  )
}

/** «(▲ 3,8 п.п.)» после значения; нет разницы — ничего (неизвестное, нейтральная строка, штуки разных изделий). */
function DeltaNote({ label, base, other }: { label: string; base: Analysis; other: Analysis }) {
  const d = compareDelta(label, base, other)
  if (!d) return null
  return (
    <span className={`delta ${d.tone}`}>
      {' ('}
      <span aria-hidden="true">{d.arrow}</span>
      <span className="sr-only">{d.spoken}</span>
      {d.text && ` ${d.text}`})
    </span>
  )
}
