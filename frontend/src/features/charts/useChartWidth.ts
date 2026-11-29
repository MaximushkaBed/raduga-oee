/**
 * Фактическая ширина SVG-графика в CSS-пикселях. Графики смены рисуются в viewBox этой ширины, поэтому
 * подписи 12 px остаются 12 px и на телефоне: при фиксированном viewBox 820 они ужимались до ~5 px.
 * Без ResizeObserver (jsdom в тестах, старый браузер) остаётся запасная ширина — прежняя геометрия.
 */
import { useCallback, useEffect, useState } from 'react'

/** Уже этого график не сужаем: оси и подписи перестали бы помещаться, SVG просто масштабируется. */
const MIN_WIDTH = 280

/** Ref для `<svg>` и его ширина; до первого замера и без ResizeObserver — `fallback`. */
export function useChartWidth(fallback: number): [(el: SVGSVGElement | null) => void, number] {
  const [el, setEl] = useState<SVGSVGElement | null>(null)
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    if (!el || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const w = Math.round(el.getBoundingClientRect().width)
      // 0 — график скрыт (неактивная вкладка): оставляем прежнюю ширину
      if (w > 0) setWidth(Math.max(MIN_WIDTH, w))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  const ref = useCallback((node: SVGSVGElement | null) => setEl(node), [])
  return [ref, width]
}
