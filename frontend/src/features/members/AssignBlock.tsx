/**
 * Один блок редактора назначений: роль, область (вся компания или участок с флажками станков)
 * и предпросмотр возможностей. Заблокированный блок виден, но не редактируется и не удаляется.
 */
import { capabilityLines, pickArea, roleOptions, scopeLabelOf, toggleMachine } from './access'
import type { Block, Catalog, RoleInfo } from './types'

export function AssignBlock({
  block,
  roles,
  catalog,
  canAssign,
  used,
  locked,
  removable,
  onChange,
  onRemove,
}: {
  block: Block
  roles: RoleInfo[]
  catalog: Catalog
  canAssign: Set<string>
  used: Set<string>
  locked: boolean
  removable: boolean
  onChange: (patch: Partial<Block>) => void
  onRemove: () => void
}) {
  const info = roles.find((r) => r.role === block.role)
  const area = catalog.areas.find((x) => x.slug === block.area)
  return (
    <div className="assign-block">
      <label className="field">
        Роль
        <select value={block.role} disabled={locked} onChange={(e) => onChange({ role: e.target.value })}>
          {roleOptions(roles, block.role, canAssign, used).map((r) => (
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
              value={block.area}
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
                    checked={block.machines.includes(mc)}
                    onChange={(e) => onChange({ machines: toggleMachine(block.machines, mc, e.target.checked) })}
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
          {capabilityLines(info, scopeLabelOf(block, catalog, info)).map((l) => (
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
