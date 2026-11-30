/**
 * Общая кнопка «ИИ объясняет»: без ключа модели видна и отключена, ответ показывает текст ИИ,
 * проверки-ссылки с основанием из чисел сервера и «Скрыть», ошибка 503 — понятным текстом.
 */
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { screenCheckHref } from '../../shared/aiExplanation'
import type { ScreenCheck, ScreenExplanation } from '../../shared/types'
import { errorReply, makeCaps, renderWithApp, reply } from '../../test/test-utils'
import { ScreenExplain } from './AiExplain'

const URL = '/api/v1/organizations/demo/analytics/explanation?source=training-01'
const TEXT = 'Главная причина простоя — поломки на втором станке. Остановки повторяются к концу смены.'

const check = (overrides: Partial<ScreenCheck> = {}): ScreenCheck => ({
  action: 'cause',
  ref: 'master:failure',
  title: 'Поломка (решение мастера)',
  machine: 'TPA-02',
  shift: 'S04',
  shift_id: 's04',
  episode: null,
  basis: { seconds: 3000, events: 2, share: 0.6, shifts: 2 },
  ...overrides,
})

const answer: ScreenExplanation = {
  kind: 'analytics',
  explanation: TEXT,
  checks: [
    check(),
    check({
      action: 'finding',
      ref: 'TPA-02:STOP:6-7',
      title: 'TPA-02 · Остановки по часам смены',
      basis: { from_hour: 6, to_hour: 7, share: 0.63, shifts_in_window: 3, shifts_total: 5, shifts: 3 },
    }),
  ],
  machines: ['TPA-01', 'TPA-02'],
  shifts_considered: 10,
  model: 'fixture',
}

function renderExplain(caps = makeCaps(['production.read', 'ai.ask']), routes = {}) {
  const user = userEvent.setup()
  const view = renderWithApp(<ScreenExplain url={URL} source="training-01" ariaLabel="Пояснение ИИ по аналитике" />, {
    caps,
    routes,
  })
  return { user, ...view }
}

describe('ScreenExplain', () => {
  it('без ключа модели кнопка видна, но отключена, и рядом подпись', async () => {
    const { fetch } = renderExplain(makeCaps(['production.read', 'ai.ask'], { ai: { configured: false } }))
    const button = await screen.findByRole('button', { name: 'ИИ объясняет' })
    expect(button).toBeDisabled()
    expect(screen.getByText('ИИ не подключён на этом стенде')).toBeVisible()
    expect(fetch.callsTo('POST', URL.split('?')[0])).toHaveLength(0)
  })

  it('без права ai.ask кнопки нет', async () => {
    renderExplain(makeCaps(['production.read']))
    await screen.findByTestId('location')
    expect(screen.queryByRole('button', { name: 'ИИ объясняет' })).toBeNull()
  })

  it('показывает текст ИИ и проверки со ссылками и основанием, «Скрыть» убирает блок', async () => {
    const { user, fetch } = renderExplain(makeCaps(['production.read', 'ai.ask'], { ai: { configured: true } }), {
      [`POST ${URL}`]: reply(answer),
    })
    await user.click(await screen.findByRole('button', { name: 'ИИ объясняет' }))
    expect(await screen.findByText(TEXT)).toBeVisible()
    expect(screen.getByText('ИИ', { selector: '.ai-badge' })).toBeVisible()
    const cause = screen.getByRole('link', { name: 'Открыть смену с этой причиной · Поломка (решение мастера)' })
    expect(cause).toHaveAttribute('href', '/shifts/s04?source=training-01&tab=states')
    expect(screen.getByText('50 мин · 60% простоя · 2 смены')).toBeVisible()
    expect(screen.getByText('6–7-й час смены · 63% минут · в 3 из 5 смен')).toBeVisible()
    expect(screen.getByText(/По данным 10 смен · TPA-01, TPA-02 · fixture/)).toBeVisible()
    expect(fetch.callsTo('POST', URL.split('?')[0])[0].search.get('source')).toBe('training-01')
    await user.click(screen.getByRole('button', { name: 'Скрыть' }))
    expect(screen.queryByText(TEXT)).toBeNull()
    expect(screen.getByRole('button', { name: 'ИИ объясняет' })).toBeEnabled()
  })

  it('ошибка 503 not_configured — понятный текст', async () => {
    const { user } = renderExplain(undefined, {
      [`POST ${URL}`]: errorReply(503, 'not_configured', 'На сервере не задан OPENAI_API_KEY.'),
    })
    await user.click(await screen.findByRole('button', { name: 'ИИ объясняет' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('ИИ на этом стенде не подключён.')
  })
})

describe('screenCheckHref', () => {
  it('ведёт в очередь остановок, на эпизод в панели или на вкладку смены', () => {
    expect(screenCheckHref(check({ action: 'stops' }), 'training-01')).toBe(
      '/events?source=training-01&shift=s04&status=all',
    )
    expect(screenCheckHref(check({ action: 'episode', episode: 2 }), 'training-01')).toBe(
      '/shifts/s04?source=training-01&panel=episode%3A2',
    )
    expect(screenCheckHref(check({ action: 'output' }), 'training-01')).toBe(
      '/shifts/s04?source=training-01&tab=output',
    )
  })
})
