/**
 * Перемещение и масштаб схемы участка: зажать и потянуть — сдвиг, Ctrl/⌘ + колесо или кнопки — масштаб.
 * Обычное колесо остаётся прокрутке страницы: иначе план перехватывал бы скролл всего экрана.
 * Сдвиг ограничен так, чтобы план не уезжал за рамку; при масштабе 1 он целиком виден и не двигается.
 * Если план потянули, следующий клик гасится — иначе отпускание мыши над карточкой открыло бы смену.
 */
import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react'

export const MIN_SCALE = 1
export const MAX_SCALE = 3
const STEP = 1.25
/** Сдвиг меньше этого, пикселей, — ещё клик, а не перетаскивание. */
const DRAG_THRESHOLD = 4

export interface View {
  scale: number
  x: number
  y: number
}

const IDENTITY: View = { scale: 1, x: 0, y: 0 }

/** Сдвиг в пределах рамки: увеличенный план не открывает пустоту по краям. */
export function clampView(v: View, width: number, height: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale))
  const minX = width - width * scale
  const minY = height - height * scale
  return { scale, x: Math.min(0, Math.max(minX, v.x)), y: Math.min(0, Math.max(minY, v.y)) }
}

/** Масштаб вокруг точки (px внутри рамки): точка под курсором остаётся на месте. */
export function zoomAt(v: View, factor: number, px: number, py: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, v.scale * factor))
  const k = scale / v.scale
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k }
}

export function usePanZoom() {
  const frame = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View>(IDENTITY)
  // последнее состояние для нативного слушателя колеса, который подписывается один раз
  const latest = useRef(view)
  latest.current = view
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null)
  const suppressClick = useRef(false)

  const size = () => ({ w: frame.current?.clientWidth ?? 0, h: frame.current?.clientHeight ?? 0 })
  const apply = useCallback((next: View) => {
    const { w, h } = size()
    setView(clampView(next, w, h))
  }, [])

  const zoomBy = (factor: number) => {
    const { w, h } = size()
    apply(zoomAt(view, factor, w / 2, h / 2))
  }

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false }
  }
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
    if (!d.moved) {
      d.moved = true
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    apply({ scale: view.scale, x: d.vx + dx, y: d.vy + dy })
  }
  const onPointerUp = () => {
    suppressClick.current = drag.current?.moved ?? false
    drag.current = null
  }
  const onClickCapture = (e: { preventDefault: () => void; stopPropagation: () => void }) => {
    if (!suppressClick.current) return
    suppressClick.current = false
    e.preventDefault()
    e.stopPropagation()
  }
  // React вешает onWheel пассивным слушателем — preventDefault там не работает и страница масштабировалась бы
  // вместе с планом; поэтому слушатель нативный с passive: false
  useEffect(() => {
    const el = frame.current
    if (!el) return
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      const rect = el.getBoundingClientRect()
      apply(zoomAt(latest.current, e.deltaY < 0 ? STEP : 1 / STEP, e.clientX - rect.left, e.clientY - rect.top))
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [apply])

  return {
    frame,
    view,
    zoomIn: () => zoomBy(STEP),
    zoomOut: () => zoomBy(1 / STEP),
    reset: () => setView(IDENTITY),
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onClickCapture },
  }
}
