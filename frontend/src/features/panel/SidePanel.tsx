/**
 * Боковая панель справа поверх экрана: остановка или замедление открываются, не уводя с обзора смены.
 * Закрытие — крестик, Esc или клик по затемнению; фокус переходит в панель (заголовок), чтобы
 * клавиатура и экранный чтец были в ней. «Открыть полностью» — прежняя страница, она остаётся
 * для длинной работы (очередь мастера, все циклы).
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { IconArrow } from '../../shared/icons'

export function SidePanel({
  title,
  fullUrl,
  onClose,
  children,
}: {
  title: string
  fullUrl: string
  onClose: () => void
  children: ReactNode
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  // onClose приходит новой функцией на каждом рендере; без ref эффект перезапускался бы и уводил фокус
  // из поля комментария на заголовок при каждом нажатии клавиши
  const close = useRef(onClose)
  useEffect(() => {
    close.current = onClose
  }, [onClose])
  useEffect(() => {
    const opener = document.activeElement
    heading.current?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      if (opener?.isConnected && (opener instanceof HTMLElement || opener instanceof SVGElement)) {
        opener.focus({ preventScroll: true })
      }
    }
  }, [])

  return (
    <div className="side-panel-layer">
      <div className="side-panel-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="side-panel" role="dialog" aria-modal="true" aria-labelledby="side-panel-title">
        <header className="side-panel-head">
          <h2 id="side-panel-title" tabIndex={-1} ref={heading}>
            {title}
          </h2>
          <Link className="link" to={fullUrl}>
            Открыть полностью <IconArrow />
          </Link>
          <button
            type="button"
            className="btn btn-ghost side-panel-close"
            onClick={onClose}
            aria-label="Закрыть панель"
          >
            ×
          </button>
        </header>
        <div className="side-panel-body">{children}</div>
      </aside>
    </div>
  )
}
