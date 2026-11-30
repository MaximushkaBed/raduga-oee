/**
 * Пояснение ИИ к прогнозу на экране 07: видно только с правом `ai.ask` на станок прогона, ответ сервера
 * показывается как текст модели со сменами-основаниями, «не настроено» — честное состояние, а не сбой.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../../test/render-app'
import { errorReply, makeCaps, reply, type MockHandler } from '../../test/test-utils'
import { forecastFor, makeForecastDetail } from '../../test/data/forecast'
import { ApiError } from '../../shared/api'
import { canExplain, explanationErrorText } from '../../shared/aiExplanation'

const ORG = '/api/v1/organizations/demo'
const fc = forecastFor(15)

function renderWith(permissions: string[], explain?: MockHandler) {
  const routes: Record<string, MockHandler> = {
    [`GET ${ORG}/forecasts/${fc.id}`]: reply(makeForecastDetail(fc, { forecasts: [fc] })),
  }
  if (explain) routes[`POST ${ORG}/forecasts/${fc.id}/explanation`] = explain
  return renderApp(`/forecasts/${fc.id}`, { caps: makeCaps(permissions), routes })
}

describe('canExplain', () => {
  const caps = (machines: string[]) => ({ permissions: { 'ai.ask': { any: machines.length > 0, machines } } })
  it('право ai.ask именно на станок прогона', () => {
    expect(canExplain(caps(['TPA-01']), 'TPA-01')).toBe(true)
    expect(canExplain(caps(['TPA-02']), 'TPA-01')).toBe(false)
    expect(canExplain({ permissions: {} }, 'TPA-01')).toBe(false)
    expect(canExplain(null, 'TPA-01')).toBe(false)
  })
})

describe('explanationErrorText', () => {
  it.each([
    ['not_configured', 'ИИ на этом стенде не подключён'],
    ['rate_limited', 'Модель сейчас перегружена'],
    ['connection_error', 'Нет связи с моделью'],
    ['invalid_output', 'Модель ответила не по правилам'],
  ])('%s — понятный текст', (code, text) => {
    expect(explanationErrorText(new ApiError(503, code, 'x'))).toContain(text)
  })
  it('прочее — текст сервера; не ApiError — общий текст', () => {
    expect(explanationErrorText(new ApiError(404, 'not_found', 'Прогноз не найден.'))).toBe('Прогноз не найден.')
    expect(explanationErrorText(new Error('boom'))).toBe('Не удалось получить пояснение.')
  })
})

describe('ForecastPage: пояснение ИИ', () => {
  it('без права ai.ask блока нет', async () => {
    renderWith(['production.read', 'scenarios.read'])
    await screen.findByRole('heading', { name: 'Прогноз', level: 1 })
    expect(screen.queryByRole('region', { name: 'Пояснение ИИ' })).toBeNull()
  })

  it('«Пояснить прогноз» — текст модели, смены-основания и пометка, что число посчитано без ИИ', async () => {
    const { fetch } = renderWith(
      ['production.read', 'scenarios.read', 'ai.ask'],
      reply({
        explanation: 'Выпуск снижается примерно на 10 шт за смену; диапазон учитывает разброс последних смен.',
        source_shifts: ['D12', 'D13', 'D14'],
        model: 'gpt-test',
      }),
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Пояснить прогноз' }))
    const block = screen.getByRole('region', { name: 'Пояснение ИИ' })
    expect(await screen.findByText(/Выпуск снижается примерно на 10 шт/)).toBeInTheDocument()
    expect(block).toHaveTextContent('Основание: смены D12, D13, D14 · модель gpt-test')
    expect(block).toHaveTextContent('число и диапазон посчитаны без ИИ')
    expect(fetch.callsTo('POST', `${ORG}/forecasts/${fc.id}/explanation`)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Пояснить ещё раз' })).toBeEnabled()
  })

  it('ИИ не подключён (503 not_configured) — честный текст, прогноз на месте', async () => {
    renderWith(
      ['production.read', 'scenarios.read', 'ai.ask'],
      errorReply(503, 'not_configured', 'Модель не настроена.'),
    )
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Пояснить прогноз' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ИИ на этом стенде не подключён')
    expect(screen.getByText('Прогноз выпуска').nextElementSibling).toHaveTextContent('шт')
  })
})
