/**
 * Очередь остановок за день (из сводки руководителя): `?date=` вместо `?shift=`, остановки всех доступных
 * смен дня, у строки — станок и смена, ссылки и «следующая» сохраняют день, возврат — в сводку этого дня.
 */
import { screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../../test/render-app'
import { makeCaps, reply } from '../../test/test-utils'
import { makeEventDetail, makeEventRow } from '../../test/data/events'
import { makeAnalysis } from '../../test/fixtures'
import { queueScope, scopeParams } from './scope'

const ORG = '/api/v1/organizations/demo'
const caps = makeCaps(['production.read', 'evidence.read', 'decisions.confirm'])
const s01 = makeEventRow()
const s02 = makeEventRow({ id: 'S02-D0', shift_id: 'shift-s02', shift: 'S02', machine: 'TPA-02' })

describe('queueScope', () => {
  it('день важнее смены; без обоих — смена самого события; без всего — нет области', () => {
    expect(queueScope(new URLSearchParams('date=2026-11-01&shift=s1'), 's9')).toEqual({
      kind: 'day',
      date: '2026-11-01',
    })
    expect(queueScope(new URLSearchParams('shift=s1'), 's9')).toEqual({ kind: 'shift', shift: 's1' })
    expect(queueScope(new URLSearchParams(''), 's9')).toEqual({ kind: 'shift', shift: 's9' })
    expect(queueScope(new URLSearchParams(''), null)).toEqual({ kind: 'none' })
  })
  it('scopeParams: ровно один параметр', () => {
    expect(scopeParams({ kind: 'day', date: 'd' })).toEqual({ date: 'd' })
    expect(scopeParams({ kind: 'shift', shift: 's' })).toEqual({ shift: 's' })
    expect(scopeParams({ kind: 'none' })).toEqual({})
  })
})

describe('EventsIndex / EventsPage: очередь дня', () => {
  const routes = {
    [`GET ${ORG}/events`]: reply({ data: [s01, s02] }),
    [`GET ${ORG}/events/S01-D0`]: reply(makeEventDetail()),
    [`GET ${ORG}/events/S02-D0`]: reply(
      makeEventDetail({ id: 'S02-D0', shift_id: 'shift-s02', shift: 'S02', machine: 'TPA-02' }),
    ),
    [`GET ${ORG}/shifts/shift-s01/analysis`]: reply(makeAnalysis()),
    [`GET ${ORG}/shifts/shift-s02/analysis`]: reply(makeAnalysis()),
  }

  it('/events?date= — очередь дня запрашивается по дате, без смены; открывается первое событие с тем же днём', async () => {
    const { fetch } = renderApp('/events?source=training-01&date=2026-11-01&status=pending', { caps, routes })
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent(
        '/events/S01-D0?source=training-01&date=2026-11-01&status=pending',
      ),
    )
    const first = fetch.callsTo('GET', `${ORG}/events`)[0].search
    expect(first.get('date')).toBe('2026-11-01')
    expect(first.get('shift')).toBeNull()
  })

  it('экран дня: заголовок дня, строки со станком и сменой, ссылки сохраняют день, показателей одной смены нет', async () => {
    renderApp('/events/S01-D0?source=training-01&date=2026-11-01&status=pending', { caps, routes })
    expect(await screen.findByRole('heading', { name: /Разбор остановок за 1 ноября 2026/ })).toBeInTheDocument()
    const queue = screen.getByRole('region', { name: 'Очередь остановок' })
    const second = await within(queue).findByRole('link', { name: /TPA-02 · S02 ·/ })
    expect(second).toHaveAttribute('href', '/events/S02-D0?source=training-01&date=2026-11-01&status=pending')
    expect(screen.getByRole('link', { name: /К сводке дня/ })).toHaveAttribute(
      'href',
      '/overview?source=training-01&date=2026-11-01',
    )
    expect(screen.queryByText('Простой', { selector: '.head-kpis span' })).toBeNull()
  })

  it('очередь смены — как раньше: без станка у строки, показатели смены в шапке', async () => {
    renderApp('/events/S01-D0?source=training-01&shift=shift-s01&status=pending', {
      caps,
      routes: { ...routes, [`GET ${ORG}/events`]: reply({ data: [s01] }) },
    })
    expect(await screen.findByRole('heading', { name: /^Разбор остановок · смена S01/ })).toBeInTheDocument()
    expect(await screen.findByText('Простой', { selector: '.head-kpis span' })).toBeInTheDocument()
    const queue = screen.getByRole('region', { name: 'Очередь остановок' })
    expect(within(queue).queryByText(/TPA-01 · S01 ·/)).toBeNull()
  })
})
