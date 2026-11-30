/** Раскладка станков на условном плане: по три в ряд, неполный ряд по центру, здание растёт вниз. */
import { describe, expect, it } from 'vitest'
import { floorLayout, PER_ROW } from './floorLayout'

describe('floorLayout', () => {
  it('до трёх станков — один ряд по центру зала', () => {
    const one = floorLayout(1)
    const mid = (one.hall.x1 + one.hall.x2) / 2
    expect(one.bays.map((b) => b.x)).toEqual([mid])
    const three = floorLayout(3)
    expect(new Set(three.bays.map((b) => b.cardTop)).size).toBe(1)
    expect(three.bays[2].x - three.bays[0].x).toBeCloseTo(three.bayWidth * 2)
  })

  it('пять станков — два ряда (3 + 2), второй ряд по центру, здание выше', () => {
    const five = floorLayout(5)
    const rows = [...new Set(five.bays.map((b) => b.cardTop))]
    expect(rows).toHaveLength(2)
    const second = five.bays.slice(PER_ROW)
    const mid = (five.hall.x1 + five.hall.x2) / 2
    expect((second[0].x + second[1].x) / 2).toBeCloseTo(mid)
    expect(five.height).toBeGreaterThan(floorLayout(3).height)
    // проезд — ниже последнего ряда карточек
    expect(five.laneY).toBeGreaterThan(Math.max(...five.bays.map((b) => b.cardTop)))
  })

  it('без смен — пустой зал, но здание рисуется', () => {
    const none = floorLayout(0)
    expect(none.bays).toEqual([])
    expect(none.height).toBeGreaterThan(0)
  })
})
