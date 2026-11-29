/** Вкладка «Организация» экрана 17: каталог участков и станков (только просмотр). */
import type { MembersData } from './types'

/** Каталог, к которому привязываются области доступа; редактирование каталога — следующий этап. */
export function OrgTab({ membersData }: { membersData: MembersData }) {
  return (
    <section className="panel">
      <h2>{membersData.organization.title}</h2>
      <p className="muted small">
        Каталог участков и станков, к которым привязываются области доступа. Изменение каталога — следующий этап.
      </p>
      <table className="table compact">
        <thead>
          <tr>
            <th>Участок</th>
            <th>Станки</th>
          </tr>
        </thead>
        <tbody>
          {membersData.catalog.areas.map((a) => (
            <tr key={a.slug}>
              <td>{a.title}</td>
              <td>{a.machines.join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
