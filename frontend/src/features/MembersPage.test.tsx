/**
 * Экран 17 «Участники и доступ» целиком, через маршруты приложения: таблица, вкладки, панель доступа,
 * сохранение назначений, блокировка, журнал и приглашения. Проверяется, что уходит на сервер и как
 * экран отражает права из `abilities` (ADR-0007): сервер всё равно проверит каждое изменение сам,
 * но интерфейс не должен предлагать действие, которое заведомо будет отклонено, или молча менять
 * чужой доступ.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { dateTime } from '../shared/format'
import {
  ADMIN_MEMBER,
  adminView,
  assignment,
  auditEntry,
  makeInvitation,
  makeMembersData,
  membersCaps,
  OPERATOR_MEMBER,
  OWNER_MEMBER,
  ownerMe,
  READ_ONLY_ABILITIES,
  withMember,
} from '../test/data/members'
import { renderApp } from '../test/render-app'
import { errorReply, reply, type MockReply, type MockRoutes } from '../test/test-utils'
import type { InvitationRow, MembersData } from './members/types'

const ORG = '/api/v1/organizations/demo'

function renderMembers(
  query = '',
  {
    data = makeMembersData(),
    invitations = [] as InvitationRow[],
    members,
    routes = {},
  }: { data?: MembersData; invitations?: InvitationRow[]; members?: MockReply; routes?: MockRoutes } = {},
) {
  const user = userEvent.setup()
  const view = renderApp(`/settings/members${query}`, {
    me: ownerMe(),
    caps: membersCaps(),
    routes: {
      [`GET ${ORG}/members`]: members ?? reply(data),
      [`GET ${ORG}/invitations`]: reply({ data: invitations }),
      ...routes,
    },
  })
  return { user, ...view }
}

const location = () => screen.getByTestId('location').textContent
const panel = () => screen.getByRole('complementary', { name: 'Доступ участника' })
const row = (name: string) => screen.getByRole('row', { name: new RegExp(name) })
const loaded = () => screen.findByRole('heading', { name: 'Участники и доступ' })

describe('MembersPage: таблица участников', () => {
  it('шапка с организацией, текущим пользователем и его ролями; строка на участника', async () => {
    renderMembers()
    await loaded()
    expect(screen.getByText(/ТОО «Радуга» ·/)).toHaveTextContent('ТОО «Радуга» · Сергей Волков · Владелец · Мастер')
    const rows = within(screen.getByRole('table')).getAllByRole('row')
    // заголовок + четыре участника
    expect(rows).toHaveLength(5)
    expect(row('Дмитрий Соколов')).toHaveTextContent('Оператор')
    expect(row('Дмитрий Соколов')).toHaveTextContent('TPA-01')
    expect(row('Дмитрий Соколов')).toHaveTextContent('Активен')
  })

  it('у владельца-мастера в колонке области — область мастера, у себя — пометка «(вы)»', async () => {
    renderMembers()
    await loaded()
    const sergey = row('Сергей Волков')
    expect(sergey).toHaveTextContent('(вы)')
    expect(within(sergey).getAllByRole('cell')[1]).toHaveTextContent('Владелец, Мастер')
    expect(within(sergey).getAllByRole('cell')[2]).toHaveTextContent(/^Пластмассы$/)
    expect(row('Алексей Петров')).toHaveTextContent('Настройки организации')
  })

  it('заблокированный участник виден со статусом «Заблокирован»', async () => {
    const data = withMember(makeMembersData(), { ...OPERATOR_MEMBER, status: 'disabled' })
    renderMembers('', { data })
    await loaded()
    expect(row('Дмитрий Соколов')).toHaveTextContent('Заблокирован')
  })

  it('пока список грузится — индикатор загрузки', async () => {
    renderMembers('', { members: { ...reply(makeMembersData()), delay: 50 } })
    // сначала грузится сессия (свой индикатор), потом в оболочке экрана — список участников
    await waitFor(() => expect(document.querySelector('.crumbs')).toHaveTextContent('Радуга/Настройки/Участники'))
    expect(screen.getByText('Загрузка…')).toBeInTheDocument()
    await loaded()
  })

  it('403 — понятный текст о правах вместо таблицы', async () => {
    renderMembers('', { members: errorReply(403, 'forbidden', 'org.members.read') })
    expect(await screen.findByRole('alert')).toHaveTextContent('Недостаточно прав для этого раздела.')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(screen.queryByText('org.members.read')).not.toBeInTheDocument()
  })

  it('без права приглашать кнопки «Пригласить участника» нет', async () => {
    renderMembers('', { data: makeMembersData({ abilities: READ_ONLY_ABILITIES }) })
    await loaded()
    expect(screen.queryByRole('button', { name: /Пригласить участника/ })).not.toBeInTheDocument()
  })
})

describe('MembersPage: вкладки', () => {
  it('«Организация» показывает каталог участков и станков, адрес запоминает вкладку', async () => {
    const { user } = renderMembers()
    await loaded()
    await user.click(screen.getByRole('tab', { name: 'Организация' }))
    expect(location()).toBe('/settings/members?tab=org')
    expect(screen.getByRole('tab', { name: 'Организация' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('row', { name: /Пластмассы/ })).toHaveTextContent('TPA-01, TPA-02')
    expect(screen.getByRole('row', { name: /Сборка/ })).toHaveTextContent('ASM-01')
    // таблицы участников на этой вкладке нет
    expect(screen.queryByText('Дмитрий Соколов')).not.toBeInTheDocument()
  })

  it('«Участники» убирает вкладку из адреса и возвращает таблицу', async () => {
    const { user } = renderMembers('?tab=org')
    await loaded()
    expect(document.querySelector('.crumbs')).toHaveTextContent('Радуга/Настройки/Организация')
    await user.click(screen.getByRole('tab', { name: 'Участники' }))
    expect(location()).toBe('/settings/members')
    expect(screen.getByRole('tab', { name: 'Участники' })).toHaveAttribute('aria-selected', 'true')
    expect(row('Дмитрий Соколов')).toBeInTheDocument()
  })

  it('«Подключения» не притворяются рабочими: неактивны и помечены «скоро»', async () => {
    renderMembers()
    await loaded()
    const soon = screen.getByText('Подключения')
    expect(soon).toHaveAttribute('aria-disabled', 'true')
    expect(soon).toHaveTextContent('скоро')
    expect(screen.queryByRole('tab', { name: /Подключения/ })).not.toBeInTheDocument()
  })
})

describe('MembersPage: панель доступа участника', () => {
  it('клик по строке открывает панель, адрес хранит выбранного участника', async () => {
    const { user } = renderMembers()
    await loaded()
    await user.click(row('Дмитрий Соколов'))
    expect(location()).toBe('/settings/members?member=m-operator')
    expect(within(panel()).getByText(/Дмитрий Соколов/)).toHaveTextContent('Дмитрий Соколов · sokolov')
  })

  it('панель открывается прямо по адресу — переживает перезагрузку', async () => {
    renderMembers('?member=m-operator')
    await loaded()
    const p = panel()
    expect(within(p).getByRole('combobox', { name: 'Роль' })).toHaveValue('operator')
    expect(within(p).getByRole('combobox', { name: 'Область доступа' })).toHaveValue('plastics')
    expect(within(p).getByRole('checkbox', { name: 'TPA-01' })).toBeChecked()
    expect(within(p).getByRole('checkbox', { name: 'TPA-02' })).not.toBeChecked()
  })

  it('предпросмотр возможностей — как в макете редактора Дмитрия', async () => {
    renderMembers('?member=m-operator')
    await loaded()
    const items = within(panel())
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(items).toEqual(
      expect.arrayContaining(['✓ Просмотр смен TPA-01', '✓ Добавление наблюдений', '✓ Решения мастера: просмотр']),
    )
  })

  it('неизвестный участник в адресе — панели нет, таблица на месте', async () => {
    renderMembers('?member=m-gone')
    await loaded()
    expect(screen.queryByRole('complementary', { name: 'Доступ участника' })).not.toBeInTheDocument()
    expect(row('Дмитрий Соколов')).toBeInTheDocument()
  })

  it('без изменений сохранять нечего; отметили и сняли станок — снова нечего', async () => {
    const { user } = renderMembers('?member=m-operator')
    await loaded()
    const save = within(panel()).getByRole('button', { name: 'Сохранить доступ' })
    expect(save).toBeDisabled()
    const tpa2 = within(panel()).getByRole('checkbox', { name: 'TPA-02' })
    await user.click(tpa2)
    expect(save).toBeEnabled()
    expect(panel()).toHaveTextContent('Изменения не сохранены')
    await user.click(tpa2)
    expect(save).toBeDisabled()
    expect(panel()).not.toHaveTextContent('Изменения не сохранены')
  })

  it('сохранение: в теле нормализованные назначения и ревизия, таблица — из ответа сервера', async () => {
    const saved = withMember(makeMembersData(), {
      ...OPERATOR_MEMBER,
      revision: 4,
      assignments: [assignment('operator', 'area', ['plastics'])],
    })
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: { [`PUT ${ORG}/members/m-operator/assignments`]: reply(saved) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('checkbox', { name: 'TPA-02' }))
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))

    await waitFor(() => expect(row('Дмитрий Соколов')).toHaveTextContent('Пластмассы'))
    const [put] = fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)
    // оба станка участка — значит, весь участок: новые станки «Пластмасс» войдут в доступ сами
    expect(put.body).toEqual({
      assignments: [{ role: 'operator', scope_type: 'area', scope_ids: ['plastics'] }],
      expected_revision: 3,
    })
    // панель пересоздана на новой ревизии: исходное состояние — уже сохранённое
    expect(within(panel()).getByRole('button', { name: 'Сохранить доступ' })).toBeDisabled()
  })

  it.fails('БАГ: после сохранения видно «Доступ сохранён…»', async () => {
    // БАГ: MemberEditor ставит savedNote и тут же отдаёт ответ наверх; MembersPage пересоздаёт панель
    // по key `${id}-${revision}`, а сервер после изменения всегда увеличивает revision — новая панель
    // монтируется с savedNote=false, и подтверждение сохранения не показывается никогда.
    const saved = withMember(makeMembersData(), { ...OPERATOR_MEMBER, revision: 4 })
    const { user } = renderMembers('?member=m-operator', {
      routes: { [`PUT ${ORG}/members/m-operator/assignments`]: reply(saved) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('checkbox', { name: 'TPA-02' }))
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    expect(await within(panel()).findByText(/Доступ сохранён/, {}, { timeout: 300 })).toBeInTheDocument()
  })

  it('смена участка отмечает все его станки и сохраняется участком', async () => {
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: { [`PUT ${ORG}/members/m-operator/assignments`]: reply(makeMembersData()) },
    })
    await loaded()
    await user.selectOptions(within(panel()).getByRole('combobox', { name: 'Область доступа' }), 'Сборка')
    expect(within(panel()).getByRole('checkbox', { name: 'ASM-01' })).toBeChecked()
    expect(within(panel()).queryByRole('checkbox', { name: 'TPA-01' })).not.toBeInTheDocument()
    expect(panel()).toHaveTextContent('Просмотр смен участка «Сборка»')
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    await waitFor(() => expect(fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)).toHaveLength(1))
    expect(fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)[0].body).toMatchObject({
      assignments: [{ role: 'operator', scope_type: 'area', scope_ids: ['assembly'] }],
    })
  })

  it('вторая роль — отдельным блоком со своей областью', async () => {
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: { [`PUT ${ORG}/members/m-operator/assignments`]: reply(makeMembersData()) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: '+ Добавить роль с отдельной областью' }))
    const [, second] = within(panel()).getAllByRole('combobox', { name: 'Роль' })
    // одна роль — один блок: роль первого блока второму не предлагается
    expect(within(second).queryByRole('option', { name: 'Оператор' })).not.toBeInTheDocument()
    await user.selectOptions(second, 'Наблюдатель')
    const [, secondArea] = within(panel()).getAllByRole('combobox', { name: 'Область доступа' })
    await user.selectOptions(secondArea, 'Вся компания')
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))

    await waitFor(() => expect(fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)).toHaveLength(1))
    expect(fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)[0].body).toEqual({
      assignments: [
        { role: 'operator', scope_type: 'machine', scope_ids: ['TPA-01'] },
        { role: 'viewer', scope_type: 'organization', scope_ids: [] },
      ],
      expected_revision: 3,
    })
  })

  it('единственную роль убрать нельзя, одну из двух — можно', async () => {
    const { user, fetch } = renderMembers('?member=m-owner', {
      routes: { [`PUT ${ORG}/members/m-owner/assignments`]: reply(makeMembersData()) },
    })
    await loaded()
    const removes = within(panel()).getAllByRole('button', { name: 'Убрать роль' })
    expect(removes).toHaveLength(2)
    await user.click(removes[1])
    expect(within(panel()).queryByRole('button', { name: 'Убрать роль' })).not.toBeInTheDocument()
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    await waitFor(() => expect(fetch.callsTo('PUT', `${ORG}/members/m-owner/assignments`)).toHaveLength(1))
    expect(fetch.callsTo('PUT', `${ORG}/members/m-owner/assignments`)[0].body).toEqual({
      assignments: [{ role: 'owner', scope_type: 'organization', scope_ids: [] }],
      expected_revision: 7,
    })
  })

  it('последнего владельца не снять: отказ сервера 409 показывается текстом, панель не закрывается', async () => {
    const { user } = renderMembers('?member=m-owner', {
      routes: {
        [`PUT ${ORG}/members/m-owner/assignments`]: errorReply(
          409,
          'last_owner',
          'Нельзя снять последнего активного владельца: сначала назначьте другого.',
        ),
      },
    })
    await loaded()
    const [ownerRole] = within(panel()).getAllByRole('combobox', { name: 'Роль' })
    await user.selectOptions(ownerRole, 'Руководитель')
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Нельзя снять последнего активного владельца')
    expect(location()).toBe('/settings/members?member=m-owner')
    // правка не потеряна: её можно исправить и сохранить снова
    expect(panel()).toHaveTextContent('Изменения не сохранены')
  })

  it('одновременная правка: 409 version_conflict — текст сервера', async () => {
    const { user } = renderMembers('?member=m-operator', {
      routes: {
        [`PUT ${ORG}/members/m-operator/assignments`]: errorReply(
          409,
          'version_conflict',
          'Доступ участника изменился. Обновите данные.',
        ),
      },
    })
    await loaded()
    await user.click(within(panel()).getByRole('checkbox', { name: 'TPA-02' }))
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Доступ участника изменился. Обновите данные.')
  })

  it('пока идёт сохранение, кнопка занята — повторного запроса нет', async () => {
    const { user, fetch } = renderMembers('?member=m-operator', {
      // задержка с запасом: клик по занятой кнопке должен успеть прийтись на время запроса
      routes: { [`PUT ${ORG}/members/m-operator/assignments`]: { ...reply(makeMembersData()), delay: 300 } },
    })
    await loaded()
    await user.click(within(panel()).getByRole('checkbox', { name: 'TPA-02' }))
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    const busy = within(panel()).getByRole('button', { name: 'Сохранение…' })
    expect(busy).toBeDisabled()
    await user.click(busy)
    await waitFor(() => expect(within(panel()).getByRole('button', { name: 'Сохранить доступ' })).toBeInTheDocument())
    expect(fetch.callsTo('PUT', `${ORG}/members/m-operator/assignments`)).toHaveLength(1)
  })

  it('«Отмена» и ✕ закрывают панель без запроса на сервер', async () => {
    const { user, fetch } = renderMembers('?member=m-operator')
    await loaded()
    await user.click(within(panel()).getByRole('checkbox', { name: 'TPA-02' }))
    await user.click(within(panel()).getByRole('button', { name: 'Отмена' }))
    expect(location()).toBe('/settings/members')
    expect(screen.queryByRole('complementary', { name: 'Доступ участника' })).not.toBeInTheDocument()

    await user.click(row('Анна Морозова'))
    await user.click(within(panel()).getByRole('button', { name: 'Закрыть' }))
    expect(location()).toBe('/settings/members')
    expect(fetch.calls.filter((c) => c.method !== 'GET')).toEqual([])
  })
})

describe('MembersPage: что можно назначать (ADR-0007)', () => {
  it('администратор видит роли владельца и мастера, но не может их менять или убрать', async () => {
    renderMembers('?member=m-owner', { data: adminView() })
    await loaded()
    const p = within(panel())
    for (const select of p.getAllByRole('combobox', { name: 'Роль' })) expect(select).toBeDisabled()
    expect(p.getAllByText('Эту роль меняет только владелец.')).toHaveLength(2)
    expect(p.queryByRole('button', { name: 'Убрать роль' })).not.toBeInTheDocument()
    expect(p.getByRole('group', { name: 'Станки в области' })).toBeDisabled()
  })

  it('администратор добавляет базовую роль, не трогая привилегированные: они уходят как были', async () => {
    const { user, fetch } = renderMembers('?member=m-owner', {
      data: adminView(),
      routes: { [`PUT ${ORG}/members/m-owner/assignments`]: reply(adminView()) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: '+ Добавить роль с отдельной областью' }))
    const roles = within(panel()).getAllByRole('combobox', { name: 'Роль' })
    // привилегированные роли администратору не предлагаются
    expect(
      within(roles[2])
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Оператор', 'Наблюдатель'])
    await user.click(within(panel()).getByRole('button', { name: 'Сохранить доступ' }))
    await waitFor(() => expect(fetch.callsTo('PUT', `${ORG}/members/m-owner/assignments`)).toHaveLength(1))
    expect(fetch.callsTo('PUT', `${ORG}/members/m-owner/assignments`)[0].body).toEqual({
      assignments: [
        { role: 'owner', scope_type: 'organization', scope_ids: [] },
        { role: 'master', scope_type: 'area', scope_ids: ['plastics'] },
        { role: 'operator', scope_type: 'area', scope_ids: ['plastics'] },
      ],
      expected_revision: 7,
    })
  })

  it('администратор не может выдать оператору привилегированную роль', async () => {
    renderMembers('?member=m-operator', { data: adminView() })
    await loaded()
    const roleSelect = within(panel()).getByRole('combobox', { name: 'Роль' })
    expect(
      within(roleSelect)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Оператор', 'Наблюдатель'])
  })

  it('свои назначения меняет только владелец: у администратора своя панель только для чтения', async () => {
    renderMembers('?member=m-admin', { data: adminView() })
    await loaded()
    const p = within(panel())
    expect(p.queryByRole('combobox')).not.toBeInTheDocument()
    expect(p.queryByRole('button', { name: '+ Добавить роль с отдельной областью' })).not.toBeInTheDocument()
    expect(p.queryByRole('button', { name: 'Сохранить доступ' })).not.toBeInTheDocument()
    expect(p.getByText('Администратор')).toBeInTheDocument()
    expect(p.getByText('Свои роли может менять только владелец организации.')).toBeInTheDocument()
  })

  it('владелец меняет свои назначения сам', async () => {
    renderMembers('?member=m-owner')
    await loaded()
    expect(within(panel()).getAllByRole('combobox', { name: 'Роль' })[0]).toBeEnabled()
  })

  it('без права назначать — назначения списком, без сохранения и блокировки', async () => {
    renderMembers('?member=m-owner', { data: makeMembersData({ abilities: READ_ONLY_ABILITIES }) })
    await loaded()
    const p = within(panel())
    expect(p.getByText('Владелец').closest('li')).toHaveTextContent('Владелец · Вся компания')
    expect(p.getByText('Мастер').closest('li')).toHaveTextContent('Мастер · Пластмассы')
    expect(p.queryByRole('button', { name: 'Сохранить доступ' })).not.toBeInTheDocument()
    expect(p.queryByRole('button', { name: /Заблокировать/ })).not.toBeInTheDocument()
    expect(p.queryByText('Свои роли может менять только владелец организации.')).not.toBeInTheDocument()
  })
})

describe('MembersPage: блокировка участника', () => {
  it('блокировка: POST disable, панель и таблица — по ответу сервера', async () => {
    const disabled = withMember(makeMembersData(), { ...OPERATOR_MEMBER, status: 'disabled', revision: 4 })
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: { [`POST ${ORG}/members/m-operator/disable`]: reply(disabled) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: 'Заблокировать участника' }))
    expect(
      await within(panel()).findByText('Участник заблокирован: данные организации ему недоступны.'),
    ).toBeInTheDocument()
    expect(within(panel()).getByRole('button', { name: 'Разблокировать участника' })).toBeEnabled()
    expect(row('Дмитрий Соколов')).toHaveTextContent('Заблокирован')
    expect(fetch.callsTo('POST', `${ORG}/members/m-operator/disable`)[0].body).toBeUndefined()
  })

  it('разблокировка: POST enable', async () => {
    const data = withMember(makeMembersData(), { ...OPERATOR_MEMBER, status: 'disabled' })
    const { user, fetch } = renderMembers('?member=m-operator', {
      data,
      routes: { [`POST ${ORG}/members/m-operator/enable`]: reply(makeMembersData()) },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: 'Разблокировать участника' }))
    await waitFor(() => expect(row('Дмитрий Соколов')).toHaveTextContent('Активен'))
    expect(fetch.callsTo('POST', `${ORG}/members/m-operator/enable`)).toHaveLength(1)
  })

  it('отказ сервера (последний владелец) — текст ошибки, статус не меняется', async () => {
    const data = makeMembersData({ members: [OWNER_MEMBER, { ...ADMIN_MEMBER, is_self: true }] })
    const { user } = renderMembers('?member=m-owner', {
      data,
      routes: {
        [`POST ${ORG}/members/m-owner/disable`]: errorReply(
          409,
          'last_owner',
          'Нельзя заблокировать последнего активного владельца.',
        ),
      },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: 'Заблокировать участника' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent(
      'Нельзя заблокировать последнего активного владельца.',
    )
    expect(row('Сергей Волков')).toHaveTextContent('Активен')
  })

  it('себя заблокировать нельзя — кнопки в своей панели нет', async () => {
    renderMembers('?member=m-owner')
    await loaded()
    expect(within(panel()).queryByRole('button', { name: /блокировать/i })).not.toBeInTheDocument()
  })

  it('обрыв связи при блокировке — «Нет связи с сервером.»', async () => {
    const { user } = renderMembers('?member=m-operator', {
      routes: { [`POST ${ORG}/members/m-operator/disable`]: { networkError: true } },
    })
    await loaded()
    await user.click(within(panel()).getByRole('button', { name: 'Заблокировать участника' }))
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Нет связи с сервером.')
  })
})

describe('MembersPage: история изменений доступа', () => {
  const audit = `${ORG}/members/m-operator/audit`

  it('журнал грузится только при раскрытии, один раз', async () => {
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: {
        [`GET ${audit}`]: reply({
          data: [
            auditEntry(),
            auditEntry({
              action: 'member_disabled',
              actor: null,
              created_at: '2026-11-27T18:00:00+05:00',
              before: { status: 'active' },
              after: { status: 'disabled' },
            }),
          ],
        }),
      },
    })
    await loaded()
    expect(fetch.callsTo('GET', audit)).toHaveLength(0)
    const summary = within(panel()).getByText('История изменений доступа')
    await user.click(summary)
    const items = await within(panel()).findAllByText(/изменён доступ|заблокирован/)
    expect(items[0].closest('li')).toHaveTextContent(
      `${dateTime('2026-11-28T10:15:00+05:00')} · изменён доступ · Сергей Волков → Оператор: TPA-01`,
    )
    // у системной записи нет автора, у не-назначений — хвоста
    expect(items[1].closest('li')).toHaveTextContent(
      new RegExp(`^${dateTime('2026-11-27T18:00:00+05:00')} · заблокирован$`),
    )

    await user.click(summary)
    await user.click(summary)
    expect(fetch.callsTo('GET', audit)).toHaveLength(1)
  })

  it('пустой журнал — «Изменений пока не было.»', async () => {
    const { user } = renderMembers('?member=m-operator', { routes: { [`GET ${audit}`]: reply({ data: [] }) } })
    await loaded()
    await user.click(within(panel()).getByText('История изменений доступа'))
    expect(await within(panel()).findByText('Изменений пока не было.')).toBeInTheDocument()
  })

  it('ошибка журнала — текст вместо вечной «Загрузки…»; повторное раскрытие пробует снова', async () => {
    const { user, fetch } = renderMembers('?member=m-operator', {
      routes: { [`GET ${audit}`]: errorReply(500, 'error', 'Журнал временно недоступен.') },
    })
    await loaded()
    const summary = within(panel()).getByText('История изменений доступа')
    await user.click(summary)
    expect(await within(panel()).findByText('Журнал временно недоступен.')).toBeInTheDocument()

    fetch.routes[`GET ${audit}`] = reply({ data: [] })
    await user.click(summary)
    await user.click(summary)
    expect(await within(panel()).findByText('Изменений пока не было.')).toBeInTheDocument()
  })
})

describe('MembersPage: приглашения', () => {
  const invitations = [
    makeInvitation(),
    makeInvitation({
      id: 'inv-2',
      label: null,
      status: 'accepted',
      accepted_by: 'Ирина Ким',
      assignments: [assignment('viewer')],
    }),
  ]
  const invitePanel = () => screen.getByRole('complementary', { name: 'Приглашение участника' })

  it('таблица приглашений: кому, роли, статус, срок; отозвать можно только ожидающее', async () => {
    renderMembers('', { invitations })
    await loaded()
    const pending = screen.getByRole('row', { name: /Оператор ночной смены/ })
    expect(pending).toHaveTextContent('Оператор: TPA-02')
    expect(pending).toHaveTextContent('Ожидает')
    expect(pending).toHaveTextContent(dateTime('2026-12-05T09:00:00+05:00'))
    expect(within(pending).getByRole('button', { name: 'Отозвать' })).toBeInTheDocument()

    const accepted = screen.getByRole('row', { name: /Ирина Ким/ })
    expect(accepted).toHaveTextContent('—')
    expect(accepted).toHaveTextContent('Принято · Ирина Ким')
    expect(within(accepted).queryByRole('button', { name: 'Отозвать' })).not.toBeInTheDocument()
  })

  it('без приглашений блока нет', async () => {
    renderMembers()
    await loaded()
    expect(screen.queryByRole('heading', { name: 'Приглашения' })).not.toBeInTheDocument()
  })

  it('без права приглашать отозвать нельзя', async () => {
    renderMembers('', { invitations, data: makeMembersData({ abilities: READ_ONLY_ABILITIES }) })
    await loaded()
    expect(screen.queryByRole('button', { name: 'Отозвать' })).not.toBeInTheDocument()
  })

  it('отзыв: POST revoke и перечитанный список', async () => {
    const { user, fetch } = renderMembers('', {
      invitations,
      routes: { [`POST ${ORG}/invitations/inv-1/revoke`]: reply({ ok: true }) },
    })
    await loaded()
    fetch.routes[`GET ${ORG}/invitations`] = reply({
      data: [makeInvitation({ status: 'revoked' }), invitations[1]],
    })
    await user.click(screen.getByRole('button', { name: 'Отозвать' }))
    await waitFor(() =>
      expect(screen.getByRole('row', { name: /Оператор ночной смены/ })).toHaveTextContent('Отозвано'),
    )
    expect(fetch.callsTo('POST', `${ORG}/invitations/inv-1/revoke`)).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Отозвать' })).not.toBeInTheDocument()
  })

  it('отказ при отзыве — текст сервера', async () => {
    const { user } = renderMembers('', {
      invitations,
      routes: { [`POST ${ORG}/invitations/inv-1/revoke`]: errorReply(409, 'not_pending', 'Приглашение уже принято.') },
    })
    await loaded()
    await user.click(screen.getByRole('button', { name: 'Отозвать' }))
    expect(await screen.findByText('Приглашение уже принято.')).toBeInTheDocument()
  })

  it('создание: форма по умолчанию — оператор на одном станке; в теле подпись и назначения', async () => {
    const { user, fetch } = renderMembers('', {
      routes: {
        [`POST ${ORG}/invitations`]: reply(
          { id: 'inv-9', path: '/invite/tok-9', expires_at: '2026-12-06T12:00:00+05:00', delivery: 'copy_link' },
          201,
        ),
      },
    })
    await loaded()
    await user.click(screen.getByRole('button', { name: '+ Пригласить участника' }))
    expect(location()).toBe('/settings/members?invite=1')
    const p = within(invitePanel())
    expect(p.getByRole('combobox', { name: 'Роль' })).toHaveValue('operator')
    expect(p.getByRole('checkbox', { name: 'TPA-01' })).toBeChecked()
    expect(p.getByRole('checkbox', { name: 'TPA-02' })).not.toBeChecked()

    await user.type(p.getByRole('textbox', { name: 'Кого приглашаете (для себя)' }), 'Оператор ночной смены')
    await user.click(p.getByRole('button', { name: 'Создать ссылку-приглашение' }))

    expect(await p.findByText('Приглашение создано.')).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/invitations`)[0].body).toEqual({
      label: 'Оператор ночной смены',
      assignments: [{ role: 'operator', scope_type: 'machine', scope_ids: ['TPA-01'] }],
    })
    // список приглашений перечитан, чтобы новое было видно сразу
    await waitFor(() => expect(fetch.callsTo('GET', `${ORG}/invitations`)).toHaveLength(2))
  })

  it('ссылка показывается один раз целиком, копируется в буфер; срок — по ответу сервера', async () => {
    const { user } = renderMembers('?invite=1', {
      routes: {
        [`POST ${ORG}/invitations`]: reply({ path: '/invite/tok-9', expires_at: '2026-12-06T12:00:00+05:00' }, 201),
      },
    })
    await loaded()
    await user.click(within(invitePanel()).getByRole('button', { name: 'Создать ссылку-приглашение' }))
    const link = await within(invitePanel()).findByRole('textbox', { name: 'Ссылка для сотрудника' })
    expect(link).toHaveValue(`${window.location.origin}/invite/tok-9`)
    expect(link).toHaveAttribute('readonly')
    // при фокусе ссылка выделяется целиком — на случай, если копировать придётся вручную
    await user.click(link)
    expect([(link as HTMLInputElement).selectionStart, (link as HTMLInputElement).selectionEnd]).toEqual([
      0,
      (link as HTMLInputElement).value.length,
    ])
    expect(invitePanel()).toHaveTextContent(`действует до ${dateTime('2026-12-06T12:00:00+05:00')}`)

    await user.click(within(invitePanel()).getByRole('button', { name: 'Скопировать ссылку' }))
    expect(await within(invitePanel()).findByText('Ссылка скопирована.')).toBeInTheDocument()
    await expect(navigator.clipboard.readText()).resolves.toBe(`${window.location.origin}/invite/tok-9`)

    await user.click(within(invitePanel()).getByRole('button', { name: 'Готово' }))
    expect(location()).toBe('/settings/members')
  })

  it('буфер обмена недоступен — просьба выделить ссылку вручную', async () => {
    const { user } = renderMembers('?invite=1', {
      routes: { [`POST ${ORG}/invitations`]: reply({ path: '/invite/t', expires_at: '2026-12-06T12:00:00+05:00' }) },
    })
    await loaded()
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    await user.click(within(invitePanel()).getByRole('button', { name: 'Создать ссылку-приглашение' }))
    await user.click(await within(invitePanel()).findByRole('button', { name: 'Скопировать ссылку' }))
    expect(
      await within(invitePanel()).findByText('Браузер не дал скопировать — выделите ссылку вручную.'),
    ).toBeInTheDocument()
  })

  it('пустая подпись уходит как null; ошибка сервера — текст в панели', async () => {
    const { user, fetch } = renderMembers('?invite=1', {
      routes: {
        [`POST ${ORG}/invitations`]: errorReply(
          403,
          'forbidden',
          'Мастера, руководителя и администратора назначает только владелец.',
        ),
      },
    })
    await loaded()
    await user.click(within(invitePanel()).getByRole('button', { name: 'Создать ссылку-приглашение' }))
    expect(
      await within(invitePanel()).findByText('Мастера, руководителя и администратора назначает только владелец.'),
    ).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/invitations`)[0].body).toMatchObject({ label: null })
    expect(within(invitePanel()).queryByText('Приглашение создано.')).not.toBeInTheDocument()
  })

  it('«Отмена» закрывает приглашение; открытие участника тоже его закрывает', async () => {
    const { user } = renderMembers('?invite=1')
    await loaded()
    await user.click(within(invitePanel()).getByRole('button', { name: 'Отмена' }))
    expect(location()).toBe('/settings/members')

    await user.click(screen.getByRole('button', { name: '+ Пригласить участника' }))
    await user.click(row('Дмитрий Соколов'))
    expect(location()).toBe('/settings/members?member=m-operator')
    expect(screen.queryByRole('complementary', { name: 'Приглашение участника' })).not.toBeInTheDocument()
    expect(panel()).toBeInTheDocument()
  })
})
