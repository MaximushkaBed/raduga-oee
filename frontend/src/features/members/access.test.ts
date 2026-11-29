/**
 * Правила доступа экрана 17 без React: перевод назначений в блоки редактора и обратно, что уходит
 * на сервер и какие роли можно назначать (ADR-0007). Интерфейс лишь отражает права — но если отражение
 * ошибётся, кнопка «Сохранить» молча расширит или снимет чужой доступ, поэтому правила закреплены здесь.
 */
import { describe, expect, it } from 'vitest'
import {
  assignable,
  auditAfterText,
  blocksChanged,
  capabilityLines,
  defaultInviteBlock,
  freeRoles,
  lockedRolesOf,
  newBlock,
  pickArea,
  roleOptions,
  roleTitle,
  scopeLabelOf,
  scopeSummary,
  toAssignment,
  toBlock,
  toggleMachine,
  toPayload,
} from './access'
import type { Block, Catalog, RoleInfo } from './types'
import {
  ADMIN_ABILITIES,
  assignment,
  auditEntry,
  CATALOG,
  OWNER_ABILITIES,
  READ_ONLY_ABILITIES,
  ROLES,
} from '../../test/data/members'

const role = (r: string) => ROLES.find((x) => x.role === r)!
const block = (r: string, area: string, machines: string[] = []): Block => ({ role: r, area, machines })

describe('toBlock: назначение API → блок редактора', () => {
  it('вся организация — блок без участка и станков', () => {
    expect(toBlock(assignment('owner'), CATALOG)).toEqual(block('owner', 'org'))
  })

  it('участок — отмечены все его станки, чтобы флажки отражали реальный доступ', () => {
    expect(toBlock(assignment('master', 'area', ['plastics']), CATALOG)).toEqual(
      block('master', 'plastics', ['TPA-01', 'TPA-02']),
    )
  })

  it('участок, которого нет в каталоге, — без станков (не выдумываем доступ)', () => {
    expect(toBlock(assignment('master', 'area', ['gone']), CATALOG)).toEqual(block('master', 'gone'))
  })

  it('отдельные станки — выбирается участок, где лежат все они', () => {
    expect(toBlock(assignment('operator', 'machine', ['ASM-01']), CATALOG)).toEqual(
      block('operator', 'assembly', ['ASM-01']),
    )
  })

  it('станки из разных участков сохраняются все, даже если флажки видны только у первого участка', () => {
    const b = toBlock(assignment('operator', 'machine', ['TPA-01', 'ASM-01']), CATALOG)
    expect(b.machines).toEqual(['TPA-01', 'ASM-01'])
  })

  it('пустой каталог — станки на «всю компанию» не превращаются молча', () => {
    const empty: Catalog = { areas: [], machines: [] }
    expect(toBlock(assignment('operator', 'machine', ['TPA-01']), empty)).toEqual(block('operator', 'org', ['TPA-01']))
  })
})

describe('toAssignment: блок редактора → назначение API', () => {
  it('«вся компания» — область organization без списка', () => {
    expect(toAssignment(block('viewer', 'org'), CATALOG, ROLES)).toEqual({
      role: 'viewer',
      scope_type: 'organization',
      scope_ids: [],
    })
  })

  it('роль только на организацию (владелец, администратор) не сужается до участка', () => {
    expect(toAssignment(block('admin', 'plastics', ['TPA-01']), CATALOG, ROLES)).toEqual({
      role: 'admin',
      scope_type: 'organization',
      scope_ids: [],
    })
  })

  it('все станки участка — область «участок»: новые станки участка войдут в доступ сами', () => {
    expect(toAssignment(block('master', 'plastics', ['TPA-02', 'TPA-01']), CATALOG, ROLES)).toEqual({
      role: 'master',
      scope_type: 'area',
      scope_ids: ['plastics'],
    })
  })

  it('часть станков — область «станки», список отсортирован независимо от порядка кликов', () => {
    const c: Catalog = { areas: [{ slug: 'big', title: 'Большой', machines: ['A', 'B', 'C'] }], machines: [] }
    expect(toAssignment(block('operator', 'big', ['C', 'A']), c, ROLES)).toEqual({
      role: 'operator',
      scope_type: 'machine',
      scope_ids: ['A', 'C'],
    })
  })

  it('исходный список станков блока не сортируется на месте', () => {
    const b = block('operator', 'plastics', ['TPA-02'])
    const c: Catalog = { ...CATALOG, areas: [{ ...CATALOG.areas[0], machines: ['TPA-01', 'TPA-02', 'TPA-03'] }] }
    toAssignment({ ...b, machines: ['TPA-02', 'TPA-01'] }, c, ROLES)
    expect(b.machines).toEqual(['TPA-02'])
  })

  it('столько же станков, сколько в участке, но из другого участка — не «весь участок» (иначе доступ расширится)', () => {
    // оператор на TPA-01 и ASM-01: по числу совпадает с «Пластмассами», но TPA-02 ему не давали
    const b = toBlock(assignment('operator', 'machine', ['TPA-01', 'ASM-01']), CATALOG)
    expect(toAssignment(b, CATALOG, ROLES)).toEqual({
      role: 'operator',
      scope_type: 'machine',
      scope_ids: ['ASM-01', 'TPA-01'],
    })
  })

  it('неизвестный участок — станки как есть (сервер ответит 422, а не получит чужой участок)', () => {
    expect(toAssignment(block('operator', 'gone', ['X-1']), CATALOG, ROLES)).toEqual({
      role: 'operator',
      scope_type: 'machine',
      scope_ids: ['X-1'],
    })
  })
})

describe('toPayload: тело assignments для PUT /members/{id}/assignments и POST /invitations', () => {
  it('у каждой роли своя область: общий выбор участка не обрезает владельца и не расширяет мастера', () => {
    const blocks = [block('owner', 'org'), block('master', 'plastics', ['TPA-01'])]
    expect(toPayload(blocks, CATALOG, ROLES)).toEqual([
      { role: 'owner', scope_type: 'organization', scope_ids: [] },
      { role: 'master', scope_type: 'machine', scope_ids: ['TPA-01'] },
    ])
  })

  it('в теле только role, scope_type и scope_ids — подписи сервера назад не отправляются', () => {
    const blocks = [toBlock(assignment('operator', 'machine', ['TPA-01']), CATALOG)]
    const [a] = toPayload(blocks, CATALOG, ROLES)
    expect(Object.keys(a).sort()).toEqual(['role', 'scope_ids', 'scope_type'])
  })

  it('пустой список блоков — пустой список назначений (запрет решает сервер: 422 no_roles)', () => {
    expect(toPayload([], CATALOG, ROLES)).toEqual([])
  })

  it('станки, покрывающие участок целиком, сохраняются участком — так задумано, не ошибка', () => {
    const b = toBlock(assignment('operator', 'machine', ['ASM-01']), CATALOG)
    expect(toPayload([b], CATALOG, ROLES)).toEqual([{ role: 'operator', scope_type: 'area', scope_ids: ['assembly'] }])
  })

  it('туда и обратно: назначения сервера переживают редактор без изменений', () => {
    const fromServer = [
      assignment('owner'),
      assignment('master', 'area', ['plastics']),
      assignment('operator', 'machine', ['TPA-02']),
    ]
    const payload = toPayload(
      fromServer.map((a) => toBlock(a, CATALOG)),
      CATALOG,
      ROLES,
    )
    expect(payload).toEqual(fromServer.map(({ role, scope_type, scope_ids }) => ({ role, scope_type, scope_ids })))
  })
})

describe('blocksChanged: есть ли несохранённые изменения', () => {
  const initial = [block('operator', 'plastics', ['TPA-01'])]

  it('без изменений — false', () => {
    expect(blocksChanged(initial, initial, CATALOG, ROLES)).toBe(false)
  })

  it('отметили станок и сняли обратно — изменений нет', () => {
    const on = toggleMachine(initial[0].machines, 'TPA-02', true)
    const off = toggleMachine(on, 'TPA-02', false)
    expect(blocksChanged([{ ...initial[0], machines: off }], initial, CATALOG, ROLES)).toBe(false)
  })

  it('порядок отмеченных станков не важен', () => {
    const c: Catalog = { areas: [{ slug: 'big', title: 'Большой', machines: ['A', 'B', 'C'] }], machines: [] }
    expect(
      blocksChanged([block('operator', 'big', ['B', 'A'])], [block('operator', 'big', ['A', 'B'])], c, ROLES),
    ).toBe(false)
  })

  it('все станки участка флажками или участок из списка — одно и то же назначение', () => {
    const byArea = [block('master', 'plastics', ['TPA-01', 'TPA-02'])]
    const byChecks = [block('master', 'plastics', ['TPA-02', 'TPA-01'])]
    expect(blocksChanged(byChecks, byArea, CATALOG, ROLES)).toBe(false)
  })

  it('добавлен станок, сменилась роль, добавлен или убран блок — есть изменения', () => {
    expect(blocksChanged([block('operator', 'plastics', ['TPA-01', 'TPA-02'])], initial, CATALOG, ROLES)).toBe(true)
    expect(blocksChanged([block('viewer', 'plastics', ['TPA-01'])], initial, CATALOG, ROLES)).toBe(true)
    expect(blocksChanged([...initial, block('viewer', 'org')], initial, CATALOG, ROLES)).toBe(true)
    expect(blocksChanged([], initial, CATALOG, ROLES)).toBe(true)
  })

  it('для роли только на организацию участок в блоке не важен', () => {
    expect(blocksChanged([block('admin', 'plastics', ['TPA-01'])], [block('admin', 'org')], CATALOG, ROLES)).toBe(false)
  })
})

describe('assignable: какие роли можно назначать (ADR-0007)', () => {
  it('владелец назначает все роли, включая владельца', () => {
    expect([...assignable(ROLES, OWNER_ABILITIES)].sort()).toEqual(
      ['admin', 'manager', 'master', 'operator', 'owner', 'viewer'].sort(),
    )
  })

  it('администратор — только базовые роли: мастера, руководителя и администратора назначает только владелец', () => {
    const can = assignable(ROLES, ADMIN_ABILITIES)
    expect([...can].sort()).toEqual(['operator', 'viewer'])
    for (const privileged of ['owner', 'admin', 'manager', 'master']) expect(can.has(privileged)).toBe(false)
  })

  it('без права назначать — ни одной роли', () => {
    expect(assignable(ROLES, READ_ONLY_ABILITIES).size).toBe(0)
  })

  it('право на привилегированные без права на владельца не даёт назначить владельца', () => {
    const can = assignable(ROLES, { ...OWNER_ABILITIES, manage_ownership: false })
    expect(can.has('master')).toBe(true)
    expect(can.has('owner')).toBe(false)
  })

  it('уровень роли решает, а не её код: неизвестный уровень не назначается', () => {
    const odd = [{ ...role('viewer'), level: 'secret' } as unknown as RoleInfo]
    expect(assignable(odd, OWNER_ABILITIES).size).toBe(0)
  })
})

describe('lockedRolesOf: уже назначенные роли, которые нельзя менять', () => {
  it('администратор видит владельца и мастера заблокированными, базовую роль — нет', () => {
    const can = assignable(ROLES, ADMIN_ABILITIES)
    const assignments = [assignment('owner'), assignment('master', 'area', ['plastics']), assignment('viewer')]
    expect([...lockedRolesOf(assignments, can)].sort()).toEqual(['master', 'owner'])
  })

  it('у владельца заблокированных ролей нет', () => {
    const can = assignable(ROLES, OWNER_ABILITIES)
    expect(lockedRolesOf([assignment('owner'), assignment('admin')], can).size).toBe(0)
  })

  it('без права назначать заблокировано всё назначенное', () => {
    const locked = lockedRolesOf([assignment('operator', 'machine', ['TPA-01'])], new Set())
    expect([...locked]).toEqual(['operator'])
  })

  it('нет назначений — нечего блокировать', () => {
    expect(lockedRolesOf([], new Set()).size).toBe(0)
  })
})

describe('freeRoles и roleOptions: одна роль — один блок', () => {
  const can = assignable(ROLES, ADMIN_ABILITIES)

  it('свободные — назначаемые и ещё не использованные, в порядке справочника', () => {
    expect(freeRoles(ROLES, can, new Set(['operator'])).map((r) => r.role)).toEqual(['viewer'])
    expect(freeRoles(ROLES, can, new Set(['operator', 'viewer']))).toEqual([])
  })

  it('недоступную роль нельзя добавить новым блоком, даже если она не использована', () => {
    expect(freeRoles(ROLES, can, new Set()).map((r) => r.role)).not.toContain('master')
  })

  it('в списке блока — его текущая роль (даже чужая) и свободные назначаемые', () => {
    const used = new Set(['master', 'operator'])
    expect(roleOptions(ROLES, 'master', can, used).map((r) => r.role)).toEqual(['master', 'viewer'])
  })

  it('занятая другим блоком роль в списке не предлагается', () => {
    const used = new Set(['operator', 'viewer'])
    expect(roleOptions(ROLES, 'operator', can, used).map((r) => r.role)).toEqual(['operator'])
  })
})

describe('newBlock и defaultInviteBlock: начальные блоки', () => {
  it('новая роль — на первом участке целиком', () => {
    expect(newBlock(role('viewer'), CATALOG)).toEqual(block('viewer', 'plastics', ['TPA-01', 'TPA-02']))
  })

  it('роль только на организацию — сразу «вся компания»', () => {
    expect(newBlock(role('admin'), CATALOG)).toEqual(block('admin', 'org'))
  })

  it('каталог без участков — «вся компания»', () => {
    expect(newBlock(role('viewer'), { areas: [], machines: [] })).toEqual(block('viewer', 'org'))
  })

  it('новый блок не делит массив станков с каталогом', () => {
    const b = newBlock(role('viewer'), CATALOG)
    b.machines.push('X')
    expect(CATALOG.areas[0].machines).toEqual(['TPA-01', 'TPA-02'])
  })

  it('приглашение по умолчанию — оператор на одном станке: минимально достаточный доступ', () => {
    expect(defaultInviteBlock(CATALOG)).toEqual(block('operator', 'plastics', ['TPA-01']))
  })

  it('приглашение без каталога — оператор на всю компанию', () => {
    expect(defaultInviteBlock({ areas: [], machines: [] })).toEqual(block('operator', 'org'))
  })

  it('участок без станков — пустой список, а не [undefined] в теле запроса', () => {
    const c: Catalog = { areas: [{ slug: 'new', title: 'Новый', machines: [] }], machines: [] }
    expect(defaultInviteBlock(c)).toEqual(block('operator', 'new'))
  })
})

describe('pickArea и toggleMachine: правка области', () => {
  it('смена участка отмечает все его станки', () => {
    expect(pickArea(CATALOG, 'assembly')).toEqual({ area: 'assembly', machines: ['ASM-01'] })
  })

  it('«вся компания» и неизвестный участок — без станков', () => {
    expect(pickArea(CATALOG, 'org')).toEqual({ area: 'org', machines: [] })
    expect(pickArea(CATALOG, 'gone')).toEqual({ area: 'gone', machines: [] })
  })

  it('флажок добавляет станок в конец и убирает его, не трогая исходный массив', () => {
    const src = ['TPA-01']
    expect(toggleMachine(src, 'TPA-02', true)).toEqual(['TPA-01', 'TPA-02'])
    expect(toggleMachine(src, 'TPA-01', false)).toEqual([])
    expect(toggleMachine(src, 'ASM-01', false)).toEqual(['TPA-01'])
    expect(src).toEqual(['TPA-01'])
  })
})

describe('scopeSummary: колонка «Область доступа»', () => {
  it('у владельца-мастера показывается область производственной роли, как в макете', () => {
    expect(scopeSummary([assignment('owner'), assignment('master', 'area', ['plastics'])])).toBe('Пластмассы')
  })

  it('только владелец или администратор — их собственная подпись', () => {
    expect(scopeSummary([assignment('admin')])).toBe('Настройки организации')
    expect(scopeSummary([assignment('owner')])).toBe('Вся компания')
  })

  it('одинаковые области нескольких ролей — одной строкой, разные — через «;»', () => {
    expect(scopeSummary([assignment('manager'), assignment('viewer')])).toBe('Вся компания')
    expect(
      scopeSummary([assignment('master', 'area', ['plastics']), assignment('viewer', 'machine', ['ASM-01'])]),
    ).toBe('Пластмассы; ASM-01')
  })

  it('без назначений — пустая строка', () => {
    expect(scopeSummary([])).toBe('')
  })
})

describe('scopeLabelOf: область в предпросмотре', () => {
  it('вся компания, роль только на организацию, участок целиком', () => {
    expect(scopeLabelOf(block('viewer', 'org'), CATALOG, role('viewer'))).toBe('всей компании')
    expect(scopeLabelOf(block('admin', 'plastics', ['TPA-01']), CATALOG, role('admin'))).toBe('всей компании')
    expect(scopeLabelOf(block('master', 'plastics', ['TPA-01', 'TPA-02']), CATALOG, role('master'))).toBe(
      'участка «Пластмассы»',
    )
  })

  it('часть станков — их список; ни одного — «—»', () => {
    expect(scopeLabelOf(block('operator', 'plastics', ['TPA-01']), CATALOG)).toBe('TPA-01')
    expect(scopeLabelOf(block('operator', 'plastics', []), CATALOG)).toBe('—')
  })

  it('станки из разных участков не выдаются за участок', () => {
    expect(scopeLabelOf(block('operator', 'plastics', ['TPA-01', 'ASM-01']), CATALOG)).toBe('TPA-01, ASM-01')
  })
})

describe('capabilityLines: предпросмотр «что сможет участник»', () => {
  it('оператор на станке — как в макете редактора Дмитрия', () => {
    expect(capabilityLines(role('operator'), 'TPA-01')).toEqual([
      { ok: true, text: 'Просмотр смен TPA-01' },
      { ok: true, text: 'Добавление наблюдений' },
      { ok: true, text: 'Решения мастера: просмотр' },
      { ok: true, text: 'Запрос анализа ИИ' },
    ])
  })

  it('мастер подтверждает причины — строка «просмотр» тогда не нужна', () => {
    const texts = capabilityLines(role('master'), 'участка «Пластмассы»').map((l) => l.text)
    expect(texts).toContain('Решения мастера: подтверждение причин')
    expect(texts).not.toContain('Решения мастера: просмотр')
    expect(texts).toEqual(expect.arrayContaining(['Импорт данных станков', 'Запуск эмулятора']))
  })

  it('технический администратор: явное «нет доступа» к производству, приглашения и базовые роли', () => {
    expect(capabilityLines(role('admin'), 'всей компании')).toEqual([
      { ok: false, text: 'Производственные данные: нет доступа' },
      { ok: true, text: 'Импорт данных станков' },
      { ok: true, text: 'Приглашение участников, базовые роли' },
    ])
  })

  it('владелец назначает привилегированные роли', () => {
    expect(capabilityLines(role('owner'), 'всей компании')).toContainEqual({
      ok: true,
      text: 'Назначение мастеров, руководителей и администраторов',
    })
  })

  it('неизвестная роль — пустой предпросмотр, а не выдуманные права', () => {
    expect(capabilityLines(undefined, 'всей компании')).toEqual([])
  })
})

describe('roleTitle и auditAfterText: журнал доступа', () => {
  it('название роли из справочника; неизвестная роль — своим кодом', () => {
    expect(roleTitle(ROLES, 'master')).toBe('Мастер')
    expect(roleTitle(ROLES, 'robot')).toBe('robot')
  })

  it('«изменён доступ» — новые назначения одной строкой', () => {
    const h = auditEntry({
      after: [
        { role: 'owner', scope_type: 'organization', scope_ids: [] },
        { role: 'master', scope_type: 'machine', scope_ids: ['TPA-01', 'TPA-02'] },
      ],
    })
    expect(auditAfterText(h, ROLES)).toBe('Владелец: вся компания; Мастер: TPA-01, TPA-02')
  })

  it('другие записи и снимок не-списком — без хвоста', () => {
    expect(auditAfterText(auditEntry({ action: 'member_disabled', after: { status: 'disabled' } }), ROLES)).toBeNull()
    expect(auditAfterText(auditEntry({ after: { role: 'owner' } }), ROLES)).toBeNull()
  })

  it('сняты все роли — пустой хвост', () => {
    expect(auditAfterText(auditEntry({ after: [] }), ROLES)).toBe('')
  })
})
