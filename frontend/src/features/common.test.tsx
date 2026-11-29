/**
 * Общие состояния экранов: загрузка, ошибка (без раскрытия существования объекта, ADR-0007), пусто.
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../shared/api'
import { Empty, ErrorBox, Loading } from './common'

const NOT_FOUND = 'Объект не найден или недоступен в вашей области.'
const FORBIDDEN = 'Недостаточно прав для этого раздела.'

describe('Loading', () => {
  it('объявляется экранным чтецом (role=status)', () => {
    render(<Loading />)
    expect(screen.getByRole('status')).toHaveTextContent('Загрузка…')
  })
})

describe('ErrorBox', () => {
  it('показывается как alert', () => {
    render(<ErrorBox error={new ApiError(500, 'error', 'Сбой расчёта')} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Сбой расчёта')
  })

  it('404: общий текст, текст сервера не показывается', () => {
    render(<ErrorBox error={new ApiError(404, 'not_found', 'Смена S01 организации demo не найдена')} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(NOT_FOUND)
    expect(alert).not.toHaveTextContent('S01')
  })

  it('404 чужой организации и 404 объекта вне области выглядят одинаково (ADR-0007)', () => {
    const { container: foreign } = render(<ErrorBox error={new ApiError(404, 'not_found', 'Организация не найдена')} />)
    const { container: outOfScope } = render(<ErrorBox error={new ApiError(404, 'not_found', 'Станок вне области')} />)
    expect(foreign.textContent).toBe(outOfScope.textContent)
    expect(foreign.textContent).toBe(NOT_FOUND)
  })

  it('403: общий текст о правах, текст сервера не показывается', () => {
    render(<ErrorBox error={new ApiError(403, 'forbidden', 'Роль manager не может decisions.confirm')} />)
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(FORBIDDEN)
    expect(alert).not.toHaveTextContent('decisions.confirm')
  })

  it.each([
    [409, 'Запись уже изменена другим запросом. Обновите данные и повторите.'],
    [422, 'Некорректный запрос.'],
    [0, 'Нет связи с сервером.'],
  ])('%i: показывается текст сервера', (status, message) => {
    render(<ErrorBox error={new ApiError(status, 'x', message)} />)
    expect(screen.getByRole('alert')).toHaveTextContent(message)
  })

  it('без onRetry кнопки «Повторить» нет', () => {
    render(<ErrorBox error={new ApiError(500, 'error', 'x')} />)
    expect(screen.queryByRole('button', { name: 'Повторить' })).not.toBeInTheDocument()
  })

  it('кнопка «Повторить» вызывает onRetry — мышью и с клавиатуры', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(<ErrorBox error={new ApiError(0, 'network', 'Нет связи с сервером.')} onRetry={onRetry} />)
    const btn = screen.getByRole('button', { name: 'Повторить' })
    await user.click(btn)
    expect(onRetry).toHaveBeenCalledTimes(1)
    btn.focus()
    await user.keyboard('{Enter}')
    expect(onRetry).toHaveBeenCalledTimes(2)
  })
})

describe('Empty', () => {
  it('показывает заголовок и пояснение', () => {
    render(<Empty title="Смен пока нет" text="Загрузите CSV в разделе «Источники»." />)
    expect(screen.getByRole('heading', { name: 'Смен пока нет' })).toBeInTheDocument()
    expect(screen.getByText('Загрузите CSV в разделе «Источники».')).toBeInTheDocument()
  })
})
