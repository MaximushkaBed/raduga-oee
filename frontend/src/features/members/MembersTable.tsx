/** Таблица участников экрана 17: роли, область доступа и статус; клик по строке открывает панель доступа. */
import { IconChevron } from '../../shared/icons'
import { scopeSummary, STATUS_TITLE } from './access'
import type { Member } from './types'

/** Строка выбранного участника подсвечивается — она соответствует открытой боковой панели. */
export function MembersTable({
  members,
  selectedId,
  onSelect,
}: {
  members: Member[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  return (
    <table className="table clickable members-table">
      <thead>
        <tr>
          <th>Участник</th>
          <th>Роли</th>
          <th>Область доступа</th>
          <th>Статус</th>
          <th aria-label="Открыть" />
        </tr>
      </thead>
      <tbody>
        {members.map((x) => (
          <tr key={x.id} className={x.id === selectedId ? 'row-selected' : ''} onClick={() => onSelect(x.id)}>
            <td>
              <b>{x.user.display_name}</b>
              {x.is_self && <span className="muted small"> (вы)</span>}
            </td>
            <td>{x.assignments.map((a) => a.role_title).join(', ')}</td>
            <td>{scopeSummary(x.assignments)}</td>
            <td>
              <span className={`pill-status ${x.status}`}>
                <i /> {STATUS_TITLE[x.status]}
              </span>
            </td>
            <td className="chev">
              <IconChevron />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
