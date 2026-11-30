/**
 * Тепловая карта корреляций: строки и столбцы — показатели, в ячейке — r. Синий — растут вместе,
 * красный — один растёт, другой падает; насыщенность — сила связи. Цвет дублирует число в ячейке,
 * поэтому карта читается и без цвета. Пунктир — пара связана формулой расчёта.
 */
import type { CSSProperties } from 'react'
import { cellTitle, formatR, type CorrelationReport } from './correlations'

export function CorrelationMatrix({
  report,
  onSelect,
}: {
  report: CorrelationReport
  onSelect?: (a: number, b: number) => void
}) {
  const { metrics, cells, min_shifts } = report
  return (
    <div className="corr-scroll">
      <table className="corr-table">
        <caption className="sr-only">Матрица корреляций показателей по сменам</caption>
        <thead>
          <tr>
            <td />
            {metrics.map((m) => (
              <th key={m.key} scope="col">
                {m.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {metrics.map((a, i) => (
            <tr key={a.key}>
              <th scope="row">{a.title}</th>
              {cells[i].map((cell, j) => {
                const b = metrics[j]
                const diagonal = i === j
                const tone = cell.r === null || diagonal ? 'corr-none' : cell.r >= 0 ? 'corr-pos' : 'corr-neg'
                // насыщенность — |r|, на диагонали (всегда 1) цвета нет: там нечего сравнивать
                const style = { '--strength': cell.r === null || diagonal ? 0 : Math.abs(cell.r) } as CSSProperties
                return (
                  <td
                    key={b.key}
                    className={`corr-cell ${tone}${cell.definitional ? ' corr-formula' : ''}${diagonal ? ' corr-diag' : ''}`}
                    style={style}
                    title={diagonal ? a.title : cellTitle(a, b, cell, min_shifts)}
                  >
                    {!diagonal &&
                      (onSelect ? (
                        <button
                          type="button"
                          className="corr-open"
                          onClick={() => onSelect(i, j)}
                          aria-label={cellTitle(a, b, cell, min_shifts)}
                        >
                          {formatR(cell.r)}
                        </button>
                      ) : (
                        formatR(cell.r)
                      ))}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Шкала цвета и условные обозначения под картой. */
export function CorrelationLegend() {
  return (
    <div className="corr-legend">
      <span className="corr-scale" aria-hidden="true" />
      <span className="corr-scale-labels">
        <span>−1 · один растёт, другой падает</span>
        <span>0 · связи нет</span>
        <span>+1 · растут вместе</span>
      </span>
      <span className="muted small">
        <span className="corr-swatch corr-formula" aria-hidden="true" /> пунктир — связаны формулой расчёта · «—» — мало
        смен или показатель не менялся
      </span>
    </div>
  )
}
