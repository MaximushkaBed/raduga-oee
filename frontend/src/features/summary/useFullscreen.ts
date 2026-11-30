/**
 * Режим «во весь экран» для блока страницы (Fullscreen API браузера). Выход — той же кнопкой или Esc;
 * состояние берётся из события браузера, а не из нажатия, потому что Esc обрабатывает сам браузер.
 * Где API нет (встроенные окна, тесты), `supported` = false — кнопку не показываем.
 */
import { useEffect, useState, type RefObject } from 'react'

export function useFullscreen(target: RefObject<HTMLElement | null>) {
  const [active, setActive] = useState(false)
  const supported = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled)

  useEffect(() => {
    const sync = () => setActive(document.fullscreenElement === target.current)
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [target])

  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen()
    else void target.current?.requestFullscreen()
  }

  return { supported, active, toggle }
}
