import { useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { useSession } from './session'
import {
  IconBell,
  IconCalendar,
  IconDatabase,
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
  needs?: string
  soon?: string
}

const MAIN: NavItem[] = [
  { to: '/overview', label: 'Обзор', icon: <IconOverview />, needs: 'production.read' },
  { to: '/shifts', label: 'Смены', icon: <IconCalendar />, needs: 'production.read' },
  { to: '/events', label: 'События', icon: <IconBell />, needs: 'production.read' },
  { to: '/forecasts', label: 'Прогноз', icon: <IconTrend />, needs: 'scenarios.read' },
  { to: '/scenarios', label: 'Сценарии', icon: <IconLayers />, needs: 'scenarios.read' },
]
const BOTTOM: NavItem[] = [
  { to: '/sources', label: 'Источники', icon: <IconDatabase />, needs: 'sources.metadata.read' },
  { to: '/settings/members', label: 'Настройки', icon: <IconSettings />, needs: 'org.members.read' },
  { to: '/help', label: 'Помощь', icon: <IconHelp />, soon: 'Центр помощи — следующий этап' },
]

export function Shell({ crumbs, children }: { crumbs: ReactNode[]; children: ReactNode }) {
  const { me, caps, logout } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [menu, setMenu] = useState(false)
  const allowed = (n: NavItem) => !n.needs || caps?.permissions[n.needs]?.any

  const renderItem = (n: NavItem) =>
    n.soon ? (
      <span key={n.to} className="nav-item disabled" title={n.soon} aria-disabled="true">
        {n.icon}
        <span>{n.label}</span>
        <span className="soon">скоро</span>
      </span>
    ) : (
      <NavLink
        key={n.to}
        to={n.to}
        end={n.to === '/shifts'}
        className={({ isActive }) =>
          `nav-item${isActive || (n.to === '/overview' && location.pathname.startsWith('/shifts/')) ? ' active' : ''}`
        }
      >
        {n.icon}
        <span>{n.label}</span>
      </NavLink>
    )

  const initials = (me?.user.display_name ?? '?')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <IconLogo />
          <span>Радуга</span>
        </div>
        <div className="brand-sub">{caps?.organization.title ?? 'Производство'}</div>
        <nav className="nav" aria-label="Основная навигация">
          {MAIN.filter(allowed).map(renderItem)}
        </nav>
        <nav className="nav nav-bottom" aria-label="Служебные разделы">
          {BOTTOM.filter(allowed).map(renderItem)}
        </nav>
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
          <div className="topbar-right">
            {me?.organizations[0]?.assignments.length ? (
              <span className="role-chip" title="Ваши роли в организации">
                {Array.from(new Set(me.organizations[0].assignments.map((a) => a.role_title))).join(' · ')}
              </span>
            ) : null}
            <button
              className="avatar"
              onClick={() => setMenu((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={menu}
              title={me?.user.display_name}
            >
              {initials}
            </button>
            {menu && (
              <div className="menu" role="menu">
                <div className="menu-head">
                  <strong>{me?.user.display_name}</strong>
                  <span>{caps?.organization.title}</span>
                </div>
                <div className="menu-roles">
                  {me?.organizations[0]?.assignments.map((a, i) => (
                    <div key={i}>
                      {a.role_title}
                      <span className="muted">
                        {' · '}
                        {a.scope_type === 'organization'
                          ? 'вся организация'
                          : `${a.scope_type === 'area' ? 'участок' : 'станок'} ${a.scope_ids.join(', ')}`}
                      </span>
                    </div>
                  ))}
                </div>
                <button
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
