/**
 * Редактор назначений экрана 17: по блоку на роль, у каждой роли — своя область.
 * Общий для панели участника и для приглашения.
 */
import { assignable, freeRoles, newBlock } from './access'
import { AssignBlock } from './AssignBlock'
import type { Block, MembersData } from './types'

/**
 * Роль, которую текущий пользователь назначать не вправе (`lockedRoles` или вне `assignable`),
 * показывается, но не редактируется и не удаляется — иначе сохранение молча сняло бы её.
 */
export function BlocksEditor({
  blocks,
  setBlocks,
  membersData,
  lockedRoles,
}: {
  blocks: Block[]
  setBlocks: (b: Block[]) => void
  membersData: MembersData
  lockedRoles: Set<string>
}) {
  const canAssign = assignable(membersData.roles, membersData.abilities)
  const used = new Set(blocks.map((b) => b.role))
  const update = (i: number, patch: Partial<Block>) =>
    setBlocks(blocks.map((b, j) => (j === i ? { ...b, ...patch } : b)))
  const free = freeRoles(membersData.roles, canAssign, used)

  return (
    <div className="blocks">
      {blocks.map((b, i) => (
        <AssignBlock
          key={i}
          block={b}
          roles={membersData.roles}
          catalog={membersData.catalog}
          canAssign={canAssign}
          used={used}
          locked={lockedRoles.has(b.role) || !canAssign.has(b.role)}
          removable={blocks.length > 1}
          onChange={(patch) => update(i, patch)}
          onRemove={() => setBlocks(blocks.filter((_, j) => j !== i))}
        />
      ))}
      {free.length > 0 && (
        <button
          type="button"
          className="link"
          onClick={() => setBlocks([...blocks, newBlock(free[0], membersData.catalog)])}
        >
          + Добавить роль с отдельной областью
        </button>
      )}
    </div>
  )
}
