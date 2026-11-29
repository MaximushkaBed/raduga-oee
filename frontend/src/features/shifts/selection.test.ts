import { describe, expect, it } from 'vitest'
import { parseSelection, toggleSelection, withSelection } from './selection'

describe('выбор смен для сравнения', () => {
  it('parseSelection: не больше двух, без пустых и повторов', () => {
    expect(parseSelection(new URLSearchParams('cmp=a,b,c'))).toEqual(['a', 'b'])
    expect(parseSelection(new URLSearchParams('cmp=a,,a'))).toEqual(['a'])
    expect(parseSelection(new URLSearchParams(''))).toEqual([])
  })

  it('toggleSelection: отметить, снять; третью — нельзя (старая не заменяется молча)', () => {
    expect(toggleSelection([], 'a')).toEqual(['a'])
    expect(toggleSelection(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleSelection(['a', 'b'], 'c')).toEqual(['a', 'b'])
    expect(toggleSelection(['a', 'b'], 'a')).toEqual(['b'])
  })

  it('withSelection: пустой выбор убирает параметр; остальные параметры и исходный объект не трогает', () => {
    const src = new URLSearchParams('source=training-01&cmp=a')
    expect(withSelection(src, ['a', 'b']).toString()).toBe('source=training-01&cmp=a%2Cb')
    expect(withSelection(src, []).toString()).toBe('source=training-01')
    expect(src.get('cmp')).toBe('a')
  })
})
