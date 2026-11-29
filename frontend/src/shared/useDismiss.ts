/**
 * Закрытие всплывающего меню по клику вне его и по Escape — как у обычного выпадающего списка.
 * Общий для меню профиля (app/Shell.tsx) и переключателя организации (app/OrgSwitcher.tsx).
 */
import { useEffect, type RefObject } from 'react'

/**
 * Пока `open`, слушает документ и вызывает `onDismiss` при нажатии мыши вне `root` или Escape.
 * Кнопка-переключатель должна лежать внутри `root`: иначе её клик закроет меню и тут же откроет снова.
 */
export function useDismiss(root: RefObject<HTMLElement | null>, open: boolean, onDismiss: () => void) {
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) onDismiss()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss()
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [root, open, onDismiss])
}
