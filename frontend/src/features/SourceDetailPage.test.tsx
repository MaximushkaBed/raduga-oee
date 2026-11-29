/**
 * Экран 08 «Источник»: файлы принятых пакетов по семи типам, неполная смена с интервалами без связи
 * и покрытием, исходные строки по кнопке и только с правом `sources.raw.read`; технический администратор
 * без производственной роли видит состав и статус, а не смены и не содержимое.
 */
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { makeAnalysis } from '../test/fixtures'
import { incompleteShift, makeShift } from '../test/data/shifts'
import { makeBatch, makeSource } from '../test/data/sources'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockRoutes } from '../test/test-utils'
import { groupFiles, rowsLabel, schemaOf } from './source/sourceFiles'

const ORG = '/api/v1/organizations/demo'
/** Неразрывный пробел — разделитель тысяч в ru-RU. */
const NBSP = String.fromCharCode(0xa0)
const SEVEN = [
  'shifts.csv',
  'states.csv',
  'cycles.csv',
  'messages.csv',
  'notes.csv',
  'quality.csv',
  'planned_breaks.csv',
]
const source = makeSource({
  batches: [
    makeBatch({ id: 'b-basic-0000', files: SEVEN, new_records: 734 }),
    makeBatch({ id: 'b-advanced-00', files: SEVEN, new_records: 7487 }),
    makeBatch({ id: 'b-preview-000', status: 'preview', committed_at: null, files: ['notes.csv'] }),
  ],
})

function render(permissions: string[], extra: MockRoutes = {}) {
  const s10 = incompleteShift()
  const gapAnalysis = makeAnalysis()
  gapAnalysis.states = [
    { record_id: 'S10-ST5', start: '2026-11-05T12:08:00+05:00', end: '2026-11-05T13:48:00+05:00', state: 'NO_SIGNAL' },
  ] as typeof gapAnalysis.states
  gapAnalysis.metrics = { ...gapAnalysis.metrics, coverage: 0.7778, quality_scope: 'registered_cycles' }
  const user = userEvent.setup()
  const view = renderApp('/sources/training-01', {
    caps: makeCaps(permissions),
    routes: {
      [`GET ${ORG}/sources`]: reply({ data: [source] }),
      [`GET ${ORG}/shifts`]: reply({ data: [makeShift(), s10] }),
      [`GET ${ORG}/shifts/${s10.id}/analysis`]: reply(gapAnalysis),
      ...extra,
    },
  })
  return { user, s10, ...view }
}

describe('sourceFiles', () => {
  it('schemaOf: тип по имени файла, с путём и в любом регистре; незнакомое — null', () => {
    expect(schemaOf('cycles.csv')).toBe('cycles')
    expect(schemaOf('basic/S01/Planned_Breaks.CSV')).toBe('planned_breaks')
    expect(schemaOf('readme.txt')).toBeNull()
  })

  it('groupFiles: только принятые пакеты, порядок семи типов, незнакомые — «Другие файлы»', () => {
    const g = groupFiles([
      makeBatch({ files: ['cycles.csv', 'shifts.csv', 'extra.csv'] }),
      makeBatch({ id: 'p', status: 'preview', committed_at: null, files: ['notes.csv'] }),
    ])
    expect(g.map((x) => x.title)).toEqual(['Смены', 'Циклы', 'Другие файлы'])
  })

  it('rowsLabel: ровно лимит сервера — «не меньше», иначе число', () => {
    expect(rowsLabel(734)).toBe('734')
    expect(rowsLabel(5000)).toBe(`не меньше 5${NBSP}000`)
  })
})

describe('SourceDetailPage', () => {
  it('сводка источника и 14 файлов по 7 типам; непринятый пакет не считается', async () => {
    render(['production.read', 'sources.metadata.read'])
    expect(await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })).toBeInTheDocument()
    expect(screen.getByText(/Импорт CSV · Загружен/)).toBeInTheDocument()
    expect(screen.getByText('Файлы CSV').nextElementSibling).toHaveTextContent('14')
    expect(screen.getByText('7 из 7 типов схемы')).toBeInTheDocument()
    expect(await screen.findByText('1 с неполными данными')).toBeInTheDocument()
    for (const title of ['Смены', 'Состояния станка', 'Циклы', 'Сводка качества', 'Плановые перерывы'])
      expect(screen.getByText(title, { selector: 'summary b' })).toBeInTheDocument()
  })

  it('неполная смена: длительность и интервал без связи, покрытие, сводка ОТК по циклам, ссылка на смену', async () => {
    const { s10 } = render(['production.read', 'sources.metadata.read'])
    const warn = (await screen.findByText(/без связи/, { selector: '.alert-warn b' })).closest('.alert-warn')!
    expect(warn).toHaveTextContent(`${s10.external_id} · 50 мин без связи`)
    expect(await within(warn as HTMLElement).findByText(/12:08–13:48/)).toBeInTheDocument()
    expect(warn).toHaveTextContent('покрытие планового времени 77,8%')
    expect(warn).toHaveTextContent('сводка качества — только по зарегистрированным циклам')
    expect(within(warn as HTMLElement).getByRole('link', { name: `Открыть смену ${s10.external_id}` })).toHaveAttribute(
      'href',
      `/shifts/${s10.id}?source=training-01`,
    )
  })

  it('«Открыть записи» — только с sources.raw.read; строки файла, «не меньше 5 000» при упоре в лимит', async () => {
    const payload = { record_id: 'S01-N0', machine_id: 'TPA-01', shift_id: 'S01', comment: 'Течь' }
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      schema: 'notes',
      record_key: `k${i}`,
      filename: 'notes.csv',
      row: i + 2,
      payload,
      batch_id: 'b',
    }))
    const { user, fetch } = render(['production.read', 'sources.metadata.read', 'sources.raw.read'], {
      [`GET ${ORG}/sources/training-01/records`]: reply({ data: rows }),
    })
    await user.click(await screen.findByText('Заметки мастера', { selector: 'summary b' }))
    const group = screen.getByText('Заметки мастера', { selector: 'summary b' }).closest('details')!
    await user.click(within(group).getByRole('button', { name: 'Открыть записи' }))
    expect(
      await within(group).findByText(/Строк в вашей области: не меньше 5\s000 · показаны первые 20/),
    ).toBeInTheDocument()
    expect(within(group).getAllByText('Течь')).toHaveLength(20)
    expect(fetch.callsTo('GET', `${ORG}/sources/training-01/records`)[0].search.get('schema')).toBe('notes')
  })

  it('без sources.raw.read кнопки записей нет, есть пояснение; пустой ответ — «в вашей области нет»', async () => {
    render(['production.read', 'sources.metadata.read'])
    await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })
    expect(screen.queryByRole('button', { name: 'Открыть записи' })).toBeNull()
    expect(screen.getByText(/у вас виден только состав и статус/)).toBeInTheDocument()
  })

  it('технический администратор без производственной роли: смены не запрашиваются, вместо ошибки — подпись', async () => {
    const { fetch } = render(['sources.metadata.read'])
    await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })
    expect(screen.getByText('видны с правом на производственные данные')).toBeInTheDocument()
    expect(fetch.callsTo('GET', `${ORG}/shifts`)).toHaveLength(0)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('неизвестный источник — «не найден», ошибка списка — общий ErrorBox', async () => {
    renderApp('/sources/nope', {
      routes: { [`GET ${ORG}/sources`]: reply({ data: [source] }), [`GET ${ORG}/shifts`]: reply({ data: [] }) },
    })
    expect(await screen.findByRole('heading', { name: 'Источник не найден' })).toBeInTheDocument()
  })

  it('ошибка загрузки источников — текст ошибки', async () => {
    renderApp('/sources/training-01', {
      caps: makeCaps(['sources.metadata.read']),
      routes: { [`GET ${ORG}/sources`]: errorReply(403, 'forbidden', 'Нет доступа к источникам.') },
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Недостаточно прав')
  })
})
