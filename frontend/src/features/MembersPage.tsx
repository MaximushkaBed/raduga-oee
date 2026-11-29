/**
 * Экран 17 «Участники и доступ» — `/settings/members[?tab=org][&member=…|&invite=1]`.
 * Данные: `GET /members` (участники, каталог участков и станков, роли, что можно текущему пользователю),
 * `GET /invitations`; действия — `PUT /members/{id}/assignments`, `POST /members/{id}/disable|enable`,
 * `GET /members/{id}/audit`, `POST /invitations`, `POST /invitations/{id}/revoke`.
 *
 * Правила экрана (ADR-0007):
 * - что можно менять, сервер сообщает в `abilities`; кнопки и редактируемые роли — только отражение,
 *   каждое изменение сервер проверяет заново (базовые роли — владелец и администратор,
 *   привилегированные — только владелец, свои назначения — только владелец);
 * - назначение = роль + область: вся компания, участок целиком или отдельные станки;
 * - `expected_revision` защищает от одновременной правки доступа двумя людьми (сервер ответит 409);
 * - выбранный участник и открытое приглашение хранятся в адресе — панель переживает перезагрузку.
 *
 * Здесь только загрузка данных и раскладка; таблицы, панели и правила доступа — в `members/`.
 */
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl } from '../shared/api'
import { useAsync } from '../shared/useAsync'
import { ErrorBox, Loading } from './common'
import { InviteEditor } from './members/InviteEditor'
import { Invitations } from './members/Invitations'
import { MemberEditor } from './members/MemberEditor'
import { MembersTabs } from './members/MembersTabs'
import { MembersTable } from './members/MembersTable'
import { OrgTab } from './members/OrgTab'
import { withMembersParam } from './members/searchParams'
import type { InvitationRow, MembersData } from './members/types'

/** `/settings/members` — экран 17: таблица участников, приглашения и боковая панель редактора. */
export function MembersPage() {
  const { org, me, membership } = useSession()
  const [search, setSearch] = useSearchParams()
  const tab = search.get('tab') ?? 'members'
  const members = useAsync(() => api.get<MembersData>(orgUrl(org!, '/members')), [org])
  const invitations = useAsync(() => api.get<{ data: InvitationRow[] }>(orgUrl(org!, '/invitations')), [org])
  const selectedId = search.get('member')
  const inviting = search.get('invite') === '1'
  // «участник-ревизия», которую только что сохранили: панель пересоздаётся по ревизии и своё
  // подтверждение потеряла бы, поэтому оно хранится здесь
  const [savedKey, setSavedKey] = useState<string | null>(null)

  // участник и приглашение — взаимоисключающие панели: открытие одной закрывает другую
  const setParam = (k: string, v: string | null) => setSearch(withMembersParam(search, k, v), { replace: true })

  const crumbs = ['Настройки', tab === 'org' ? 'Организация' : 'Участники']
  if (members.error)
    return (
      <Shell crumbs={crumbs}>
        <ErrorBox error={members.error} />
      </Shell>
    )
  if (!members.data)
    return (
      <Shell crumbs={crumbs}>
        <Loading />
      </Shell>
    )
  const d = members.data
  const selected = d.members.find((x) => x.id === selectedId) ?? null
  const myRoles = membership?.assignments.map((a) => a.role_title) ?? []

  return (
    <Shell crumbs={crumbs}>
      <div className={`members-layout${selected || inviting ? ' with-panel' : ''}`}>
        <div>
          <div className="page-head">
            <div>
              <h1>Участники и доступ</h1>
              <div className="subtitle">
                {d.organization.title} · <b className="ink">{me?.user.display_name}</b> ·{' '}
                {Array.from(new Set(myRoles)).join(' · ')}
              </div>
            </div>
          </div>
          <MembersTabs tab={tab} onOrg={() => setParam('tab', 'org')} onMembers={() => setParam('tab', null)} />

          {tab === 'org' ? (
            <OrgTab d={d} />
          ) : (
            <>
              <p className="muted">Управляйте участниками, их ролями и доступом к данным производства.</p>
              {d.abilities.invite && (
                <button type="button" className="btn btn-primary" onClick={() => setParam('invite', '1')}>
                  + Пригласить участника
                </button>
              )}
              <MembersTable members={d.members} selectedId={selectedId} onSelect={(id) => setParam('member', id)} />
              <Invitations
                rows={invitations.data?.data ?? []}
                canInvite={d.abilities.invite}
                org={org!}
                onChanged={() => invitations.reload(true)}
              />
            </>
          )}
        </div>

        {selected && (
          <MemberEditor
            key={`${selected.id}-${selected.revision}`}
            m={selected}
            d={d}
            org={org!}
            justSaved={savedKey === `${selected.id}-${selected.revision}`}
            onClose={() => setParam('member', null)}
            onSaved={(next, what) => {
              const saved = next.members.find((x) => x.id === selected.id)
              setSavedKey(what === 'assignments' && saved ? `${saved.id}-${saved.revision}` : null)
              members.setData(next)
            }}
          />
        )}
        {inviting && !selected && (
          <InviteEditor
            d={d}
            org={org!}
            onClose={() => setParam('invite', null)}
            onCreated={() => invitations.reload(true)}
          />
        )}
      </div>
    </Shell>
  )
}
