/**
 * Сверка итога прогона с исходной сменой: эмулятор отдаёт те же строки через обычный приём
 * событий, поэтому при честном воспроизведении показатели совпадают; расхождение — сигнал ошибки.
 */
import { date, timeSec } from '../../shared/format'
import type { RunInfo } from '../../shared/types'
import { COMPARE_ROWS } from './labels'

/** Дробные секунды сохраняем: даже малая разница границ влияет на результат сверки. */
function stopInterval(window: { start: string; end: string } | null) {
  if (!window) return 'Нет записи'
  const clock = (value: string) => timeSec(value) + (value.match(/\.\d+/)?.[0] ?? '')
  const from = date(window.start)
  const until = date(window.end)
  return `${from} · ${clock(window.start)}–${from === until ? '' : until + ' · '}${clock(window.end)}`
}

/** Таблица «Прогон ↔ Исходная смена» со значком «совпадают» или «есть расхождения». */
export function RunComparison({
  comparison,
  templateShift,
}: {
  comparison: NonNullable<RunInfo['comparison']>
  templateShift: string | undefined
}) {
  const difference = comparison.first_stop_difference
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
          {difference && (
            <tr>
              <th scope="row">Остановка {difference.record_id}</th>
              <td className="num">{stopInterval(difference.replay)}</td>
              <td className="num">{stopInterval(difference.template)}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
