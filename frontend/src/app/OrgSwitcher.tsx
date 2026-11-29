/**
 * Переключатель организации под логотипом («Производство ⌄» на макете 01).
 *
 * Если организация одна, показывается просто её название — выбирать не из чего. При смене
 * организации открывается стартовый экран: адрес текущей страницы содержит id смены или события
 * прежней организации, и в новой он дал бы 404.
 */
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSession } from './session'
import { IconChevronDown } from '../shared/icons'

export function OrgSwitcher() {
  const { me, org, caps, switchOrg } = useSession()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const orgs = me?.organizations ?? []
  const title = caps?.organization.title ?? orgs.find((o) => o.slug === org)?.title ?? 'Производство'

  // закрывать по клику вне списка и по Escape — как обычный выпадающий список
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (orgs.length <= 1) return <div className="brand-sub">{title}</div>

  const choose = async (slug: string) => {
    setOpen(false)
    if (slug === org) return
    setError(null)
    try {
      await switchOrg(slug)
      navigate('/')
    } catch {
      setError('Не удалось открыть организацию. Попробуйте ещё раз.')
    }
  }

  return (
    <div className="org-switch" ref={root}>
      <button
        type="button"
        className="brand-sub org-switch-btn"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Организация: ${title}. Сменить`}
      >
        <span>{title}</span>
        <IconChevronDown />
      </button>
      {open && (
        <div className="menu org-switch-menu" role="menu">
          {orgs.map((o) => (
            <button
              type="button"
              key={o.slug}
              role="menuitemradio"
              aria-checked={o.slug === org}
              className={`org-switch-item${o.slug === org ? ' active' : ''}`}
              onClick={() => void choose(o.slug)}
            >
              {o.title}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p className="org-switch-error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
