/** Полоска «как работать»: три шага, «Понятно» скрывает её и запоминает это в браузере. */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { HowTo } from './HowTo'

afterEach(() => localStorage.clear())

describe('HowTo', () => {
  it('три шага; «Понятно» скрывает и при следующем открытии полоски нет', async () => {
    const { unmount } = render(<HowTo />)
    const box = screen.getByRole('region', { name: 'Как работать с разбором остановок' })
    expect(box.querySelectorAll('li')).toHaveLength(3)
    await userEvent.click(screen.getByRole('button', { name: 'Понятно' }))
    expect(screen.queryByRole('region', { name: 'Как работать с разбором остановок' })).toBeNull()
    unmount()
    render(<HowTo />)
    expect(screen.queryByRole('region', { name: 'Как работать с разбором остановок' })).toBeNull()
  })
})
