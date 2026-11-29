/**
 * Сверка итога прогона с исходной сменой: эмулятор отдаёт те же строки через обычный приём
 * событий, поэтому при честном воспроизведении показатели совпадают; расхождение — сигнал ошибки.
 */
import type { RunInfo } from '../../shared/types'
import { COMPARE_ROWS } from './labels'

/** Таблица «Прогон ↔ Исходная смена» со значком «совпадают» или «есть расхождения». */
export function RunComparison({
  comparison,
  templateShift,
}: {
  comparison: NonNullable<RunInfo['comparison']>
  templateShift: string | undefined
}) {
  return (
    <div className="compare">
      <h3>
        Итог прогона и исходная {templateShift}{' '}
        {comparison.identical ? (
          <span className="status status-ok">
            <i /> совпадают
          </span>
        ) : (
          <span className="text-stop">есть расхождения</span>
        )}
      </h3>
      <table className="table compact">
        <thead>
          <tr>
            <th>Показатель</th>
            <th className="num">Прогон</th>
            <th className="num">Исходная смена</th>
          </tr>
        </thead>
        <tbody>
          {COMPARE_ROWS.map(([k, label, fmt]) => (
            <tr key={k}>
              <td>{label}</td>
              <td className="num">{fmt(comparison.keys[k].replay)}</td>
              <td className="num">{fmt(comparison.keys[k].template)}</td>
            </tr>
          ))}
          <tr>
            <td>Остановок</td>
            <td className="num">{comparison.stop_events.replay}</td>
            <td className="num">{comparison.stop_events.template}</td>
          </tr>
        </tbody>
      </table>
    </div>
  )
}
