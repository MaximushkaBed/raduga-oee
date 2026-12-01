import { describe, expect, it } from 'vitest'
import { parseSelection, toggleSelection, withSelection } from './selection'

describe('выбор смен для сравнения', () => {
  it('parseSelection: не больше четырёх, без пустых и повторов, в порядке отметки', () => {
    expect(parseSelection(new URLSearchParams('cmp=a,b,c,d,e'))).toEqual(['a', 'b', 'c', 'd'])
    expect(parseSelection(new URLSearchParams('cmp=c,a'))).toEqual(['c', 'a'])
    expect(parseSelection(new URLSearchParams('cmp=a,,a'))).toEqual(['a'])
    expect(parseSelection(new URLSearchParams(''))).toEqual([])
  })

  it('toggleSelection: отметить, снять; пятую — нельзя (старая не заменяется молча)', () => {
    expect(toggleSelection([], 'a')).toEqual(['a'])
    expect(toggleSelection(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleSelection(['a', 'b'], 'c')).toEqual(['a', 'b', 'c'])
    expect(toggleSelection(['a', 'b', 'c', 'd'], 'e')).toEqual(['a', 'b', 'c', 'd'])
    expect(toggleSelection(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('withSelection: пустой выбор убирает параметр; остальные параметры и исходный объект не трогает', () => {
    const src = new URLSearchParams('source=training-01&cmp=a')
    expect(withSelection(src, ['a', 'b']).toString()).toBe('source=training-01&cmp=a%2Cb')
    expect(withSelection(src, []).toString()).toBe('source=training-01')
    expect(src.get('cmp')).toBe('a')
  })
})
