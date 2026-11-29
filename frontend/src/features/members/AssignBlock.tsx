/**
 * Один блок редактора назначений: роль, область (вся компания или участок с флажками станков)
 * и предпросмотр возможностей. Заблокированный блок виден, но не редактируется и не удаляется.
 */
import { capabilityLines, pickArea, roleOptions, scopeLabelOf, toggleMachine } from './access'
import type { Block, Catalog, RoleInfo } from './types'

export function AssignBlock({
  b,
  roles,
  catalog,
  canAssign,
  used,
  locked,
  removable,
  onChange,
  onRemove,
}: {
  b: Block
  roles: RoleInfo[]
  catalog: Catalog
  canAssign: Set<string>
  used: Set<string>
  locked: boolean
  removable: boolean
  onChange: (patch: Partial<Block>) => void
  onRemove: () => void
}) {
  const info = roles.find((r) => r.role === b.role)
  const area = catalog.areas.find((x) => x.slug === b.area)
  return (
    <div className="assign-block">
      <label className="field">
        Роль
        <select value={b.role} disabled={locked} onChange={(e) => onChange({ role: e.target.value })}>
          {roleOptions(roles, b.role, canAssign, used).map((r) => (
            <option key={r.role} value={r.role}>
              {r.title}
            </option>
          ))}
        </select>
      </label>
      {info?.org_only ? (
        <div className="muted small">Действует на всю организацию.</div>
      ) : (
        <>
          <label className="field">
            Область доступа
            <select
              value={b.area}
              disabled={locked}
              // новый участок — по умолчанию отмечены все его станки
              onChange={(e) => onChange(pickArea(catalog, e.target.value))}
            >
              <option value="org">Вся компания</option>
              {catalog.areas.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.title}
                </option>
              ))}
            </select>
          </label>
          {area && (
            <fieldset className="machines" disabled={locked}>
              <legend>Станки в области</legend>
              {area.machines.map((mc) => (
                <label key={mc} className="check">
                  <input
                    type="checkbox"
                    checked={b.machines.includes(mc)}
                    onChange={(e) => onChange({ machines: toggleMachine(b.machines, mc, e.target.checked) })}
                  />
                  {mc}
                </label>
              ))}
            </fieldset>
          )}
        </>
      )}
      <div className="caps">
        <div className="muted small">Возможности (предпросмотр)</div>
        <ul>
          {capabilityLines(info, scopeLabelOf(b, catalog, info)).map((l) => (
            <li key={l.text} className={l.ok ? 'ok' : 'no'}>
              {l.ok ? '✓' : '✕'} {l.text}
            </li>
          ))}
        </ul>
      </div>
      {!locked && removable && (
        <button type="button" className="link danger" onClick={onRemove}>
          Убрать роль
        </button>
      )}
      {locked && <div className="muted small">Эту роль меняет только владелец.</div>}
    </div>
  )
}
