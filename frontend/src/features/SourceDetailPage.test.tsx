/**
 * Экран 08 «Источник» на ответе `GET /sources/{source}`: файлы по семи типам (тип — из заголовка CSV),
 * число строк и сами строки только с правом на них, потеря связи — из производственной области,
 * `null` в ответе показывается как «нет права», а не как ноль.
 */
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { renderApp } from '../test/render-app'
import { errorReply, gated, makeCaps, reply, type MockRoutes } from '../test/test-utils'
import {
  duplicatesText,
  groupFiles,
  qualityScopeText,
  type ImportedFile,
  type SourceDetail,
} from './source/sourceFiles'

const ORG = '/api/v1/organizations/demo'
const CARD = `${ORG}/sources/training-01`
const SEVEN = ['shifts', 'states', 'cycles', 'messages', 'notes', 'quality', 'planned_breaks']
const ROWS: Record<string, [number, number]> = {
  shifts: [1, 9],
  states: [7, 63],
  cycles: [720, 7361],
  messages: [2, 18],
  notes: [2, 18],
  quality: [1, 9],
  planned_breaks: [1, 9],
}

const file = (batch: string, schema: string, readable: number | null): ImportedFile => ({
  batch_id: batch,
  schema_type: schema,
  filename: `${schema}.csv`,
  readable_records: readable,
})

function makeCard(overrides: Partial<SourceDetail> = {}): SourceDetail {
  return {
    slug: 'training-01',
    title: 'Учебный набор',
    kind: 'import',
    files: [
      ...SEVEN.map((s) => file('b-basic-0000', s, ROWS[s][0])),
      ...SEVEN.map((s) => file('b-advanced-00', s, ROWS[s][1])),
    ],
    duplicate_records: 0,
    records_by_schema: Object.fromEntries(SEVEN.map((s) => [s, ROWS[s][0] + ROWS[s][1]])),
    production: {
      shift_count: 10,
      machine_count: 2,
      signal_warnings: [
        {
          shift_id: 'shift-s10',
          shift: 'S10',
          machine: 'TPA-02',
          no_signal_seconds: 6000,
          coverage: 7 / 9,
          quality_scope: 'observed_cycles_only',
          intervals: [{ start: '2026-11-05T12:08:00+05:00', end: '2026-11-05T13:48:00+05:00', open: false }],
        },
      ],
    },
    ...overrides,
  }
}

function render(card: SourceDetail = makeCard(), extra: MockRoutes = {}) {
  const user = userEvent.setup()
  const view = renderApp('/sources/training-01', {
    caps: makeCaps(['sources.metadata.read']),
    routes: { [`GET ${CARD}`]: reply(card), ...extra },
  })
  return { user, ...view }
}

const group = (title: string) => screen.getByText(title, { selector: 'summary b' }).closest('details') as HTMLElement

describe('sourceFiles', () => {
  it('groupFiles: тип из ответа сервера, порядок семи типов, незнакомый — «Другие файлы»', () => {
    const g = groupFiles([file('b', 'cycles', 1), file('b', 'shifts', 1), file('b', 'weird', 1)])
    expect(g.map((x) => x.title)).toEqual(['Смены', 'Циклы', 'Другие файлы'])
  })
  it('duplicatesText: ноль — «не обнаружены», null — ничего, иначе число', () => {
    expect(duplicatesText(0)).toBe('Повторные записи: не обнаружены')
    expect(duplicatesText(null)).toBeNull()
    expect(duplicatesText(734)).toBe('Повторные записи: 734 (не добавлены второй раз)')
  })
  it('qualityScopeText', () => {
    expect(qualityScopeText('whole_shift')).toBeNull()
    expect(qualityScopeText('observed_cycles_only')).toMatch(/только по зарегистрированным циклам/)
  })
})

describe('SourceDetailPage', () => {
  it('один запрос карточки: 10 смен, 2 станка, 14 файлов по 7 типам, повторов нет', async () => {
    const { fetch } = render()
    expect(await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })).toBeInTheDocument()
    expect(screen.getByText(/Импорт CSV · Загружен/)).toBeInTheDocument()
    expect(screen.getByText('Смены', { selector: '.kpi-label' }).nextElementSibling).toHaveTextContent('10')
    expect(screen.getByText('Станки', { selector: '.kpi-label' }).nextElementSibling).toHaveTextContent('2')
    expect(screen.getByText('Файлы CSV').nextElementSibling).toHaveTextContent('14')
    expect(screen.getByText('7 из 7 типов схемы')).toBeInTheDocument()
    expect(screen.getByText('Повторные записи: не обнаружены')).toBeInTheDocument()
    expect(group('Циклы')).toHaveTextContent('2 файла · записей 8 081') // toHaveTextContent сводит любые пробелы, в т. ч. неразрывные, к обычному
    const pageCalls = fetch.calls.filter((c) => c.path.startsWith(`${ORG}/`) && !c.path.endsWith('/capabilities'))
    expect(pageCalls.map((c) => c.path)).toEqual([CARD])
  })

  it('потеря связи S10: интервал 12:08–13:48, 100 мин, покрытие 77,8%, сводка ОТК по циклам, ссылка на смену', async () => {
    render()
    const warn = (await screen.findByText(/без связи/, { selector: '.alert-warn b' })).closest('.alert-warn')!
    expect(warn).toHaveTextContent('TPA-02 · S10 · 100 мин без связи')
    expect(warn).toHaveTextContent('12:08–13:48')
    expect(warn).toHaveTextContent('покрытие планового времени 77,8%')
    expect(warn).toHaveTextContent('сводка качества — только по зарегистрированным циклам')
    expect(within(warn as HTMLElement).getByRole('link', { name: 'Открыть смену S10' })).toHaveAttribute(
      'href',
      '/shifts/shift-s10?source=training-01',
    )
  })

  it('строки файла по кнопке: пакет, схема, имя и страница; «Показать ещё» идёт по курсору', async () => {
    const row = (n: number) => ({
      schema: 'notes',
      record_key: `k${n}`,
      filename: 'notes.csv',
      row: n,
      payload: { record_id: `S01-N${n}`, comment: 'Течь' },
      batch_id: 'b-basic-0000',
    })
    const { user, fetch } = render(makeCard(), {
      [`GET ${CARD}/records`]: (req) =>
        req.search.get('cursor')
          ? reply({ data: [row(3)], next_cursor: null })
          : reply({ data: [row(1), row(2)], next_cursor: 'c-2' }),
    })
    await user.click(await screen.findByText('Заметки мастера', { selector: 'summary b' }))
    const buttons = within(group('Заметки мастера')).getAllByRole('button', { name: 'Открыть записи notes.csv' })
    await user.click(buttons[0])
    expect(await screen.findByText('notes.csv: показано 2 из 2')).toBeInTheDocument()
    const q = fetch.callsTo('GET', `${CARD}/records`)[0].search
    expect([q.get('batch_id'), q.get('schema'), q.get('filename'), q.get('limit')]).toEqual([
      'b-basic-0000',
      'notes',
      'notes.csv',
      '20',
    ])
    await user.click(screen.getByRole('button', { name: 'Показать ещё' }))
    expect(await screen.findByText('notes.csv: показано 3 из 2')).toBeInTheDocument()
    expect(fetch.callsTo('GET', `${CARD}/records`)[1].search.get('cursor')).toBe('c-2')
    expect(screen.queryByRole('button', { name: 'Показать ещё' })).toBeNull()
  })

  it('без права на строки (records_by_schema = null): ни чисел строк, ни кнопок, есть пояснение', async () => {
    render(makeCard({ records_by_schema: null, files: SEVEN.map((s) => file('b-basic-0000', s, null)) }))
    await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })
    expect(screen.queryByRole('button', { name: /Открыть записи/ })).toBeNull()
    expect(screen.queryByText(/записей/)).toBeNull()
    expect(screen.getByText(/у вас виден только состав и статус/)).toBeInTheDocument()
  })

  it('без производственной роли (production = null): смены и станки «—» с подписью, предупреждений нет', async () => {
    render(makeCard({ production: null, duplicate_records: null }))
    await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })
    expect(screen.getByText('видны с правом на производственные данные')).toBeInTheDocument()
    expect(screen.queryByText('Неполные данные')).toBeNull()
    expect(screen.queryByText(/Повторные записи/)).toBeNull()
  })

  it('каркас не пересоздаётся после загрузки: меню профиля, открытое во время загрузки, остаётся открытым', async () => {
    const gate = gated(reply(makeCard()))
    const { user } = render(makeCard(), { [`GET ${CARD}`]: gate.handler })
    await user.click(await screen.findByRole('button', { name: /^Меню профиля/ }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    gate.release()
    expect(await screen.findByRole('heading', { name: 'Учебный набор', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('чужой или недоступный источник — общий текст 404; «Повторить» перечитывает', async () => {
    const { user, fetch } = render(undefined, { [`GET ${CARD}`]: errorReply(404, 'not_found', 'нет') })
    expect(await screen.findByRole('alert')).toHaveTextContent('Объект не найден или недоступен')
    await user.click(screen.getByRole('button', { name: 'Повторить' }))
    expect(fetch.callsTo('GET', CARD).length).toBeGreaterThanOrEqual(2)
  })
})
