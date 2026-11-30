/** Подтверждённые причины по станку со ссылками на записи мастера в сменном отчёте. */
import { Link } from 'react-router-dom'
import { CATEGORY_TITLES, minutes } from '../../shared/format'
import type { MachineHistory } from './history'

export function StopCauses({
  shifts,
  causes,
  shiftUrl,
}: {
  shifts: MachineHistory['shifts']
  causes: NonNullable<MachineHistory['stop_causes']>
  shiftUrl: (id: string) => string
}) {
  const shiftNames = new Map(shifts.map((shift) => [shift.shift_id, shift.shift]))
  return (
    <section className="panel" aria-labelledby="machine-stop-causes">
      <h2 id="machine-stop-causes">Подтверждённые причины остановок</h2>
      {Object.keys(causes.by_category).length ? (
        <div className="summary-scroll">
          {/* stop_causes учитывает одну актуальную ревизию master_decisions на STOP; секунды исключают перерывы. */}
          <table className="table">
            <thead>
              <tr>
                <th>Причина</th>
                <th>Случаи</th>
                <th>Простой</th>
                <th>Смены</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(causes.by_category).map(([category, total]) => (
                <tr key={category}>
                  <th scope="row">{CATEGORY_TITLES[category] ?? category}</th>
                  <td>{total.event_count}</td>
                  <td>{minutes(total.planned_stop_seconds)}</td>
                  <td>
                    {total.shift_ids.map((id, index) => (
                      <span key={id}>
                        {index > 0 && ', '}
                        <Link to={shiftUrl(id) + '#accounting-heading'}>{shiftNames.get(id)}</Link>
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">Подтверждённых причин пока нет.</p>
      )}
      <p className="footnote">Остановок на проверке: {causes.pending_events}</p>
    </section>
  )
}
