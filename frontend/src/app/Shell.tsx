import { useEffect, useRef, useState, type ReactNode } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { ProductionLookup } from './ProductionLookup'
import { useSession, useSourceParam } from './session'
import {
  IconBell, IconMenu, IconSearch,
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
  { to: '/help', label: 'Помощь', icon: <IconHelp /> },
]

export function Shell({ crumbs, children }: { crumbs: ReactNode[]; children: ReactNode }) {
  const { me, caps, org, logout } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [menu, setMenu] = useState(false)
  const [overlay, setOverlay] = useState<'nav' | 'search' | 'alerts' | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const search = new URLSearchParams(location.search)
  const source = useSourceParam(search)
  const readProduction = Boolean(caps?.permissions['production.read']?.any)
  useEffect(() => {
    if (overlay && !dialog.current?.open) dialog.current?.showModal()
    if (!overlay && dialog.current?.open) dialog.current.close()
  }, [overlay])
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (readProduction && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOverlay('search')
      }
      if (e.key === 'Escape') setMenu(false)
    }
    const desktop = matchMedia('(min-width: 961px)')
    const resized = () => { if (desktop.matches) setOverlay(v => v === 'nav' ? null : v) }
    document.addEventListener('keydown', onKey)
    desktop.addEventListener('change', resized)
    return () => {
      document.removeEventListener('keydown', onKey)
      desktop.removeEventListener('change', resized)
    }
  }, [readProduction])
  const allowed = (n: NavItem) => !n.needs || caps?.permissions[n.needs]?.any

  const renderItem = (n: NavItem) =>
    (
      <NavLink
        key={n.to}
        onClick={() => setOverlay(null)}
        to={n.to}
        end={n.to === '/shifts'}
        className={({ isActive }) => `nav-item${isActive || (n.to === '/overview' && location.pathname.startsWith('/shifts/')) ? ' active' : ''}`}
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

  const navigation = <>
        <div className="brand">
          <IconLogo />
          <span>Радуга</span>
        </div>
        <div className="brand-sub">Производство</div>
        <nav className="nav" aria-label="Основная навигация">
          {MAIN.filter(allowed).map(renderItem)}
        </nav>
        <nav className="nav nav-bottom" aria-label="Служебные разделы">
          {BOTTOM.filter(allowed).map(renderItem)}
        </nav>
  </>

  return (
    <div className="shell">
      <aside className="sidebar">
        {navigation}
      </aside>
      <dialog className={overlay === 'nav' ? 'drawer-dialog' : 'lookup-dialog'} ref={dialog}
        aria-label={overlay === 'nav' ? 'Меню производства' : overlay === 'alerts' ? 'Уведомления' : 'Поиск по производству'}
        onClose={() => setOverlay(null)} onClick={e => { if (e.target === dialog.current) setOverlay(null) }}>
        {overlay === 'nav' ? <div className="drawer-inner"><button className="drawer-close tool-icon" aria-label="Закрыть меню" onClick={() => setOverlay(null)}>×</button>{navigation}</div>
          : overlay && org && readProduction && <div><ProductionLookup key={overlay + source + org} org={org} source={source} until={search.get('until')} alerts={overlay === 'alerts'} close={() => setOverlay(null)} /></div>}
      </dialog>
      <div className="main">
        <header className="topbar">
          <button className="tool-icon menu-toggle" aria-label="Открыть меню" onClick={() => setOverlay('nav')}><IconMenu /></button>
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
            {readProduction && <>
              <button className="search-launch" aria-label="Поиск по производству" onClick={() => setOverlay('search')}><IconSearch /><span>Поиск по производству</span><kbd>⌘/Ctrl K</kbd></button>
              <button className="tool-icon" aria-label="Уведомления" onClick={() => setOverlay('alerts')}><IconBell /></button>
            </>}
            {me?.organizations[0]?.assignments.length ? (
              <span className="role-chip" title="Ваши роли в организации">
                {Array.from(new Set(me.organizations[0].assignments.map((a) => a.role_title))).join(' · ')}
              </span>
            ) : null}
            <button className="avatar" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} title={me?.user.display_name}>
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
                        {a.scope_type === 'organization' ? 'вся организация' : `${a.scope_type === 'area' ? 'участок' : 'станок'} ${a.scope_ids.join(', ')}`}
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
