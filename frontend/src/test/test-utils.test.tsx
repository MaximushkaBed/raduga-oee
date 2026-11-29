/**
 * Проверка самих помощников тестов: мок fetch по таблице маршрутов и рендер с роутером и сессией.
 * На них опираются тесты страниц, поэтому их поведение закреплено отдельно.
 */
import { screen, waitFor } from '@testing-library/react'
import { useParams } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import { useSession } from '../app/session'
import { api } from '../shared/api'
import { makeCaps, makeMe, mockFetch, renderWithApp, reply } from './test-utils'

function WhoAmI() {
  const { me, caps, loading } = useSession()
  if (loading) return <p>loading</p>
  return <p>{me ? `${me.user.display_name} · ${caps?.roles.join(',')}` : 'гость'}</p>
}

function ShiftId() {
  const { id } = useParams()
  return <p>shift {id}</p>
}

describe('mockFetch', () => {
  it('сопоставляет метод + путь, путь с query точно, путь без query — с любым query', async () => {
    mockFetch({
      'GET /a?x=1': reply('точно'),
      'GET /a': reply('любой query'),
      '/b': reply('любой метод'),
    })
    await expect(api.get('/a?x=1')).resolves.toBe('точно')
    await expect(api.get('/a?x=2')).resolves.toBe('любой query')
    await expect(api.post('/b', {})).resolves.toBe('любой метод')
  })

  it('обработчик-функция получает разобранный запрос', async () => {
    const m = mockFetch({ 'POST /echo': (req) => reply({ got: req.body, key: req.headers['idempotency-key'] }) })
    await expect(api.post('/echo', { a: 1 }, { 'Idempotency-Key': 'k' })).resolves.toEqual({ got: { a: 1 }, key: 'k' })
    expect(m.callsTo('POST', '/echo')).toHaveLength(1)
  })

  it('незамоканный адрес → 501 с понятным текстом и запись в unmatched', async () => {
    const m = mockFetch()
    await expect(api.get('/nope?q=1')).rejects.toMatchObject({ status: 501, message: 'Нет мока для GET /nope?q=1' })
    expect(m.unmatched).toEqual(['GET /nope?q=1'])
  })
})

describe('renderWithApp', () => {
  it('сессия грузится из /me и /capabilities первой организации', async () => {
    const { fetch } = renderWithApp(<WhoAmI />, {
      me: makeMe(),
      caps: makeCaps(['production.read'], { roles: ['master'] }),
    })
    expect(await screen.findByText('Руководитель Демо · master')).toBeInTheDocument()
    expect(fetch.callsTo('GET', '/api/v1/organizations/demo/capabilities')).toHaveLength(1)
    expect(fetch.unmatched).toEqual([])
  })

  it('me: null — /me отвечает 401, пользователь не вошёл', async () => {
    renderWithApp(<WhoAmI />, { me: null })
    expect(await screen.findByText('гость')).toBeInTheDocument()
  })

  it('route + path дают useParams; текущий адрес виден через LocationProbe', async () => {
    const { fetch } = renderWithApp(<ShiftId />, { route: '/shifts/s1?source=training-01', path: '/shifts/:id' })
    expect(screen.getByText('shift s1')).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/shifts/s1?source=training-01')
    // дождаться загрузки сессии, чтобы её обновление состояния не пришлось на чужой тест
    await waitFor(() => expect(fetch.calls).toHaveLength(2))
  })
})
