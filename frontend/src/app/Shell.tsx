/**
 * Общая оболочка всех экранов: боковое меню, хлебные крошки «Радуга / …», роли и меню профиля.
 *
 * Пункты меню фильтруются по `/capabilities` — это только отображение, сервер проверяет доступ сам
 * (ADR-0007).
 */
import { useId, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useMatch, useNavigate } from 'react-router-dom'
import { type Membership, useSession } from './session'
import { OrgSwitcher } from './OrgSwitcher'
import { ProductionSearch } from '../features/search/ProductionSearch'
import { DemoRoleSwitch } from './DemoRoleSwitch'
import { savedDemoOrg } from './demoSession'
import { MACHINE_OWNERS } from './landing'
import { useDismiss } from '../shared/useDismiss'
import {
  IconBell,
  IconCalendar,
  IconChevronDown,
  IconDatabase,
  IconGrid,
  IconHelp,
  IconLayers,
  IconLogo,
  IconOverview,
  IconSettings,
  IconTrend,
} from '../shared/icons'

interface NavItem {
  to: string
  label: string
  icon: ReactNode
  /** Разрешение, без которого пункт скрыт (достаточно иметь его хотя бы на одном станке). */
  needs?: string
  /** Подпись для ролей, у которых это свой рабочий экран (оператор и технолог видят «Мои станки»). */
  own?: { roles: string[]; label: string }
}

const MAIN: NavItem[] = [
  { to: '/overview', label: 'Обзор', icon: <IconOverview />, needs: 'production.read' },
  { to: '/shifts', label: 'Смены', icon: <IconCalendar />, needs: 'production.read' },
  {
    to: '/machines',
    // история станка (все смены, причины, ремонты) нужна не только оператору: мастеру и руководителю тоже;
    // после «Смен»: от смены к станку — следующий шаг детализации
    label: 'Станки',
    icon: <IconLayers />,
    needs: 'production.read',
    own: { roles: MACHINE_OWNERS, label: 'Мои станки' },
  },
  { to: '/events', label: 'События', icon: <IconBell />, needs: 'production.read' },
  { to: '/analytics', label: 'Аналитика', icon: <IconGrid />, needs: 'production.read' },
  { to: '/forecasts', label: 'Прогноз', icon: <IconTrend />, needs: 'scenarios.read' },
  { to: '/scenarios', label: 'Сценарии', icon: <IconLayers />, needs: 'scenarios.read' },
]
const BOTTOM: NavItem[] = [
  { to: '/sources', label: 'Источники', icon: <IconDatabase />, needs: 'sources.metadata.read' },
  { to: '/settings/members', label: 'Настройки', icon: <IconSettings />, needs: 'org.members.read' },
  // справка открыта всем участникам: права нужны только для действий, на которые она ссылается
  { to: '/help', label: 'Помощь', icon: <IconHelp /> },
]

/** Область назначения в меню профиля: «вся организация», «участок …» или «станок …». */
function scopeLabel(a: Membership['assignments'][number]): string {
  if (a.scope_type === 'organization') return 'вся организация'
  return `${a.scope_type === 'area' ? 'участок' : 'станок'} ${a.scope_ids.join(', ')}`
}

/**
 * Каркас страницы.
 * @param crumbs хвост хлебных крошек после «Радуга» (строки или ссылки).
 */
export function Shell({ crumbs, children }: { crumbs: ReactNode[]; children: ReactNode }) {
  const { me, org, membership, caps, logout } = useSession()
  const navigate = useNavigate()
  const summary = useMatch('/overview')
  const [menu, setMenu] = useState(false)
  const profile = useRef<HTMLDivElement>(null)
  useDismiss(profile, menu, () => setMenu(false))
  const [sectionsOpen, setSectionsOpen] = useState(false)
  const sectionsId = useId()
  const sectionsButton = useRef<HTMLButtonElement>(null)
  const allowed = (item: NavItem) => !item.needs || caps?.permissions[item.needs]?.any
  const labelOf = (item: NavItem) =>
    item.own?.roles.some((role) => caps?.roles.includes(role)) ? item.own.label : item.label

  // «Смены» подсвечены и на карточке смены `/shifts/:id`, и на замедлении `/shifts/:id/cycles`
  const renderItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      onClick={() => setSectionsOpen(false)}
      className={({ isActive }) => `nav-item${isActive ? ' active' : ''}`}
    >
      {item.icon}
      <span>{labelOf(item)}</span>
    </NavLink>
  )

  // «Иван Петров» → «ИП» для аватара
  const initials = (me?.user.display_name ?? '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  return (
    <div className={summary ? 'shell' : 'shell shell-workspace'}>
      <aside
        className="sidebar"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && sectionsOpen) {
            setSectionsOpen(false)
            sectionsButton.current?.focus()
          }
        }}
      >
        <div className="sidebar-head">
          <div className="brand">
            <IconLogo />
            <span>Радуга</span>
          </div>
          <button
            type="button"
            className="sections-toggle"
            ref={sectionsButton}
            aria-expanded={sectionsOpen}
            aria-controls={sectionsId}
            onClick={() => setSectionsOpen((open) => !open)}
          >
            Разделы <IconChevronDown />
          </button>
        </div>
        {me && <OrgSwitcher />}
        <div id={sectionsId} className="sidebar-sections" data-open={sectionsOpen}>
          <nav className="nav" aria-label="Основная навигация">
            {MAIN.filter(allowed).map(renderItem)}
          </nav>
          <nav className="nav nav-bottom" aria-label="Служебные разделы">
            {BOTTOM.filter(allowed).map(renderItem)}
          </nav>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="crumbs">
            <span>Радуга</span>
            {crumbs.map((c, i) => (
              <span key={i}>
                <span className="sep">/</span>
                {c}
              </span>
            ))}
          </div>
          <div className="topbar-right" ref={profile}>
            {org &&
              caps &&
              ['production.read', 'evidence.read', 'scenarios.read'].some((p) => caps.permissions[p]?.any) && (
                <ProductionSearch key={org} org={org} caps={caps} />
              )}
            {membership?.assignments.length ? (
              <span className="role-chip" title="Ваши роли в организации">
                {/* одна роль может быть назначена на несколько областей — показываем её один раз */}
                {Array.from(new Set(membership.assignments.map((a) => a.role_title))).join(' · ')}
              </span>
            ) : null}
            {me ? (
              <button
                type="button"
                className="avatar"
                onClick={() => setMenu((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menu}
                title={me?.user.display_name}
                // инициалы «СВ» экранный чтец прочёл бы буквами — называем кнопку по назначению
                aria-label={`Меню профиля: ${me?.user.display_name ?? ''}`}
              >
                {initials}
              </button>
            ) : (
              <Link to="/login" className="link">
                Войти
              </Link>
            )}
            {me && menu && (
              <div className="menu" role="menu">
                <div className="menu-head">
                  <strong>{me?.user.display_name}</strong>
                  <span>{caps?.organization.title}</span>
                </div>
                <div className="menu-roles">
                  {membership?.assignments.map((a, i) => (
                    <div key={i}>
                      {a.role_title}
                      <span className="muted">
                        {' · '}
                        {scopeLabel(a)}
                      </span>
                    </div>
                  ))}
                </div>
                {/* учебная сессия стенда жюри: сменить роль без выхода и пароля */}
                {org && org === savedDemoOrg() && (
                  <DemoRoleSwitch place="menu" current={membership?.assignments.map((a) => a.role)} />
                )}
                <button
                  type="button"
                  role="menuitem"
                  className="btn btn-ghost"
                  onClick={async () => {
                    await logout()
                    navigate('/login')
                  }}
                >
                  Выйти
                </button>
              </div>
            )}
          </div>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  )
}
