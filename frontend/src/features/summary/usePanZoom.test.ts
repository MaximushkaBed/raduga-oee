/** Перемещение и масштаб схемы участка: план не уезжает за рамку, точка под курсором остаётся на месте. */
import { describe, expect, it } from 'vitest'
import { clampView, MAX_SCALE, zoomAt } from './usePanZoom'

describe('clampView', () => {
  it('при масштабе 1 план целиком в рамке и не сдвигается', () => {
    expect(clampView({ scale: 1, x: 120, y: -80 }, 800, 600)).toEqual({ scale: 1, x: 0, y: 0 })
  })
  it('увеличенный план сдвигается только в пределах, где нет пустоты по краям', () => {
    expect(clampView({ scale: 2, x: -1000, y: 50 }, 800, 600)).toEqual({ scale: 2, x: -800, y: 0 })
    expect(clampView({ scale: 9, x: 0, y: 0 }, 800, 600).scale).toBe(MAX_SCALE)
  })
})

describe('zoomAt', () => {
  it('точка под курсором после масштаба остаётся под курсором', () => {
    const before = { scale: 1, x: 0, y: 0 }
    const after = zoomAt(before, 2, 200, 100)
    // точка плана (200, 100) при scale 1 → на экране (200, 100); после — тоже
    expect(200 * after.scale + after.x).toBe(200)
    expect(100 * after.scale + after.y).toBe(100)
  })
  it('масштаб не выходит за пределы', () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0.5, 0, 0).scale).toBe(1)
  })
})
