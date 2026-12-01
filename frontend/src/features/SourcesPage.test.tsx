/**
 * Раздел «Источники»: история пакетов и импорт CSV в два шага — проверка (`/imports/preview`, данные
 * смен не меняются) и явное принятие (`/imports/{batch}/commit`). Главное здесь — что файлы уходят
 * настоящим multipart (FormData без ручного Content-Type, иначе потеряется граница), и что пакет с
 * ошибками, конфликтами или без новых записей принять нельзя.
 */
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { dateTime } from '../shared/format'
import { csv, IMPORT_SOURCE, makeBatch, makeReport, makeSource, STREAM_SOURCE } from '../test/data/sources'
import { renderApp } from '../test/render-app'
import { errorReply, makeCaps, reply, type MockRoutes } from '../test/test-utils'

const ORG = '/api/v1/organizations/demo'
const PREVIEW = `POST ${ORG}/imports/preview`
const COMMIT = `POST ${ORG}/imports/batch-7/commit`

const importCaps = () =>
  makeCaps(['sources.metadata.read', 'sources.import'], {
    roles: ['admin'],
    sources: [
      { slug: 'training-01', title: 'Учебный набор', kind: 'import' },
      { slug: 'plant-import', title: 'Импорт CSV цеха', kind: 'import' },
    ],
  })

function renderSources({
  sources = [makeSource(), IMPORT_SOURCE] as unknown[],
  caps = importCaps(),
  routes = {} as MockRoutes,
} = {}) {
  const user = userEvent.setup()
  const view = renderApp('/sources', { caps, routes: { [`GET ${ORG}/sources`]: reply({ data: sources }), ...routes } })
  return { user, ...view }
}

const loaded = () => screen.findByRole('heading', { name: 'Учебный набор' })
const fileInput = () => screen.getByLabelText(/Выбрать CSV/)
const checkButton = () => screen.getByRole('button', { name: 'Проверить' })
const commitButton = () => screen.getByRole('button', { name: /^Принять пакет/ })

/** Выбрать файлы и отправить на проверку. */
async function previewFiles(user: ReturnType<typeof userEvent.setup>, files = [csv('shifts.csv'), csv('cycles.csv')]) {
  await user.upload(fileInput(), files)
  await user.click(checkButton())
}

describe('SourcesPage: источники и история пакетов', () => {
  it('у каждого источника — его пакеты: короткий id, статус, время, файлы, новые записи', async () => {
    renderSources({
      sources: [
        makeSource({
          batches: [
            makeBatch(),
            makeBatch({ id: 'ffff0000-1', status: 'preview', committed_at: null, files: ['notes.csv'] }),
          ],
        }),
        IMPORT_SOURCE,
      ],
    })
    await loaded()
    expect(screen.getByText('training-01 · импорт CSV')).toBeInTheDocument()
    expect(screen.queryByText('training-01 · training')).not.toBeInTheDocument()
    expect(screen.getByText('plant-import · импорт CSV')).toBeInTheDocument()

    const committed = screen.getByRole('row', { name: /b1c2d3e4/ })
    expect(committed).toHaveTextContent('принят')
    expect(committed).toHaveTextContent(dateTime('2026-11-20T10:00:00+05:00'))
    expect(committed).toHaveTextContent('shifts.csv, cycles.csv')
    expect(committed).toHaveTextContent('412')
    expect(committed).not.toHaveTextContent('b1c2d3e4-0000')
    expect(screen.getByRole('row', { name: /ffff0000/ })).toHaveTextContent('ждёт подтверждения')
  })

  it('неизвестный статус пакета показывается как есть', async () => {
    renderSources({ sources: [makeSource({ batches: [makeBatch({ status: 'rejected' })] })] })
    await loaded()
    expect(screen.getByRole('row', { name: /b1c2d3e4/ })).toHaveTextContent('rejected')
  })

  it('ошибка загрузки списка — текст ошибки', async () => {
    renderSources({ routes: { [`GET ${ORG}/sources`]: errorReply(500, 'error', 'База источников недоступна.') } })
    expect(await screen.findByRole('alert')).toHaveTextContent('База источников недоступна.')
  })

  it('без права импорта блока загрузки нет — остаётся только история', async () => {
    renderSources({ caps: makeCaps(['sources.metadata.read']) })
    await loaded()
    expect(screen.queryByRole('heading', { name: 'Импорт файлов' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Проверить' })).not.toBeInTheDocument()
  })
})

describe('SourcesPage: проверка пакета (preview)', () => {
  it('без файлов проверять нечего; выбранные файлы перечислены', async () => {
    const { user } = renderSources()
    await loaded()
    expect(screen.getByText('файлы не выбраны')).toBeInTheDocument()
    expect(checkButton()).toBeDisabled()
    await user.upload(fileInput(), [csv('shifts.csv'), csv('states.csv')])
    expect(screen.getByText('shifts.csv, states.csv')).toBeInTheDocument()
    expect(checkButton()).toBeEnabled()
  })

  it('файлы уходят FormData: источник и все файлы, без ручного Content-Type', async () => {
    const { user, fetch } = renderSources({
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) },
    })
    await loaded()
    const files = [csv('shifts.csv', 'shift_id\nS11\n'), csv('cycles.csv')]
    await previewFiles(user, files)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })

    const [req] = fetch.callsTo('POST', `${ORG}/imports/preview`)
    expect(req.body).toBeInstanceOf(FormData)
    const fd = req.body as FormData
    expect(fd.get('source')).toBe('training-01')
    expect(fd.getAll('files').map((f) => (f as File).name)).toEqual(['shifts.csv', 'cycles.csv'])
    expect(fd.getAll('files')[0]).toBe(files[0])
    // границу multipart выставляет браузер; ручной Content-Type её бы потерял
    expect(req.headers['content-type']).toBeUndefined()
  })

  it('смена источника сбрасывает проверенный пакет, в поток импорт недоступен', async () => {
    const { user } = renderSources({
      sources: [makeSource(), IMPORT_SOURCE, STREAM_SOURCE],
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) },
    })
    await loaded()
    const source = screen.getByRole('combobox', { name: 'Источник' })
    expect(within(source).getAllByRole('option')).toHaveLength(2)
    await previewFiles(user)
    expect(commitButton()).toBeEnabled()
    await user.selectOptions(source, 'plant-import')
    expect(screen.queryByRole('button', { name: /^Принять пакет/ })).toBeNull()
    expect(checkButton()).toBeEnabled()
  })

  it('выбранный источник попадает в запрос', async () => {
    const { user, fetch } = renderSources({
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) },
    })
    await loaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Импорт CSV цеха')
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    expect((fetch.callsTo('POST', `${ORG}/imports/preview`)[0].body as FormData).get('source')).toBe('plant-import')
  })

  it('без учебного набора файлы уходят в источник, который виден в поле выбора', async () => {
    const { user, fetch } = renderSources({
      sources: [IMPORT_SOURCE],
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) },
    })
    await screen.findByRole('heading', { name: 'Импорт CSV цеха' })
    expect(screen.getByRole('combobox', { name: 'Источник' })).toHaveValue('plant-import')
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    expect((fetch.callsTo('POST', `${ORG}/imports/preview`)[0].body as FormData).get('source')).toBe('plant-import')
  })

  it('по умолчанию — источник импорта CSV, даже если первым в списке пришёл поток со станка', async () => {
    // GET /sources не упорядочен по виду; учебный CSV, ушедший в поток, получил бы «смена не найдена»
    const { user, fetch } = renderSources({
      sources: [STREAM_SOURCE, makeSource()],
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) },
    })
    await loaded()
    expect(screen.getByRole('combobox', { name: 'Источник' })).toHaveValue('training-01')
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    expect((fetch.callsTo('POST', `${ORG}/imports/preview`)[0].body as FormData).get('source')).toBe('training-01')
  })

  it('если доступен только поток, показывает причину и скрывает загрузку CSV', async () => {
    renderSources({ sources: [STREAM_SOURCE] })
    await screen.findByRole('heading', { name: 'Поток со станка (HTTP)' })
    expect(screen.queryByRole('combobox', { name: 'Источник' })).toBeNull()
    expect(screen.getByText('Нет доступных источников для импорта CSV.')).toBeVisible()
  })

  it('ручной выбор источника сохраняется', async () => {
    const { user } = renderSources({ sources: [IMPORT_SOURCE, makeSource()] })
    await loaded()
    await user.selectOptions(screen.getByRole('combobox', { name: 'Источник' }), 'Учебный набор')
    expect(screen.getByRole('combobox', { name: 'Источник' })).toHaveValue('training-01')
  })

  it('предпросмотр: строки, новые, повторы и конфликты по типам; смены пакета; число новых на кнопке', async () => {
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) } })
    await loaded()
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    const cycles = screen.getByRole('row', { name: /^cycles/ })
    expect(
      within(cycles)
        .getAllByRole('cell')
        .map((c) => c.textContent),
    ).toEqual(['cycles', '120', '118', '2', '0'])
    expect(screen.getByText(/Смены:/)).toHaveTextContent('Смены: S11 (TPA-01, новая)')
    expect(commitButton()).toHaveTextContent('Принять пакет (119 новых записей)')
    expect(commitButton()).toBeEnabled()
  })

  it('дополнение существующей смены подписано «дополнение»', async () => {
    const report = makeReport({ shifts: [{ machine: 'TPA-02', shift: 'S01', status: 'existing', records: {} }] })
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report }) } })
    await loaded()
    await previewFiles(user)
    expect(await screen.findByText(/Смены:/)).toHaveTextContent('S01 (TPA-02, дополнение)')
  })

  it('ошибки и предупреждения — понятным текстом; с ошибками пакет не принять', async () => {
    const report = makeReport({
      can_commit: false,
      warnings: [{ shift: 'S11', machine: 'TPA-01', code: 'no_signal' }],
      errors: [
        { filename: 'cycles.csv', row: 5, field: 'end', code: 'invalid_datetime' },
        { filename: null, row: null, field: 'machine_id', code: 'machine_outside_scope' },
        { filename: 'x.csv', row: null, field: null, code: 'brand_new_code' },
      ],
    })
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report }) } })
    await loaded()
    await previewFiles(user)
    expect(await screen.findByText(/^S11 TPA-01:/)).toHaveTextContent(
      'S11 TPA-01: есть интервалы без связи (данные неполные)',
    )
    expect(screen.getByText(/^cycles\.csv, строка 5/)).toHaveTextContent(
      'cycles.csv, строка 5, поле end: время без смещения или в неверном формате',
    )
    // ошибка уровня пакета (вне области импорта) — без имени файла
    expect(screen.getByText(/^пакет/)).toHaveTextContent('пакет, поле machine_id: станок вне вашей области импорта')
    // неизвестный код не теряется: общая понятная фраза, а за ней сам код
    expect(screen.getByText(/^x\.csv:/)).toHaveTextContent('x.csv: строка не прошла проверку (код brand_new_code)')
    expect(commitButton()).toBeDisabled()
  })

  it.each([
    [
      'shift_already_imported',
      'смена уже принята: дописывать в неё нельзя, загрузите обновлённые данные отдельным источником',
    ],
    ['missing_states', 'для новой смены нет файла состояний (states)'],
    ['missing_quality', 'для новой смены нет сводки качества (quality)'],
    ['missing_cycles', 'для новой смены нет файла циклов (cycles)'],
    ['outside_shift_window', 'интервал состояния выходит за границы смены'],
    ['state_overlap:S11', 'интервалы состояний пересекаются (S11)'],
    ['required', 'обязательное поле не заполнено'],
    ['invalid_number', 'ожидается число'],
    ['must_be_positive', 'значение должно быть больше нуля'],
    ['must_be_non_negative', 'значение не может быть отрицательным'],
    ['unknown_state', 'неизвестное состояние (допустимы RUN, STOP, BREAK, NO_SIGNAL)'],
    ['rejected_exceeds_produced', 'брака больше, чем произведено'],
    ['end_not_after_start', 'конец интервала не позже начала'],
    ['encoding_not_utf8', 'файл не в кодировке UTF-8'],
    ['column_count', 'число значений в строке не совпадает с заголовком'],
    ['brand_new_code:x', 'строка не прошла проверку (код brand_new_code:x)'],
  ])('код %s показывается понятным текстом, а не сырым кодом', async (code, text) => {
    const report = makeReport({
      can_commit: false,
      errors: [{ filename: 'states.csv', row: 3, field: 'shift_id', code }],
    })
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report }) } })
    await loaded()
    await previewFiles(user)
    expect(await screen.findByText(/^states\.csv, строка 3/)).toHaveTextContent(
      `states.csv, строка 3, поле shift_id: ${text}`,
    )
    expect(commitButton()).toBeDisabled()
  })

  it('битый файл: показываются только первые 20 ошибок', async () => {
    const errors = Array.from({ length: 35 }, (_, i) => ({
      filename: 'cycles.csv',
      row: i + 2,
      field: 'end',
      code: 'invalid_datetime',
    }))
    const { user } = renderSources({
      routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport({ errors, can_commit: false }) }) },
    })
    await loaded()
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    expect(screen.getAllByText(/^cycles\.csv, строка/)).toHaveLength(20)
    expect(screen.queryByText(/строка 22,/)).not.toBeInTheDocument()
  })

  it('конфликт с уже загруженными данными — видно в таблице и тексте, принять нельзя', async () => {
    const report = makeReport({
      can_commit: false,
      counts: { states: { rows: 10, new: 7, duplicate: 0, conflict: 3 } },
      errors: [{ filename: 'states.csv', row: 4, field: null, code: 'conflict_existing_key' }],
      new_records: 7,
    })
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report }) } })
    await loaded()
    await previewFiles(user, [csv('states.csv')])
    const states = await screen.findByRole('row', { name: /^states/ })
    expect(within(states).getAllByRole('cell')[4]).toHaveTextContent('3')
    expect(screen.getByText(/^states\.csv, строка 4/)).toHaveTextContent(
      'запись с тем же ключом уже есть с другим содержимым',
    )
    expect(commitButton()).toBeDisabled()
  })

  it('повтор уже загруженных строк: новых записей нет — принимать нечего', async () => {
    const report = makeReport({
      counts: { cycles: { rows: 120, new: 0, duplicate: 120, conflict: 0 } },
      new_records: 0,
    })
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report }) } })
    await loaded()
    await previewFiles(user)
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    expect(commitButton()).toHaveTextContent('(0 новых записей)')
    expect(commitButton()).toBeDisabled()
  })

  it('отказ сервера при проверке — его текст; предпросмотра нет', async () => {
    const { user } = renderSources({ routes: { [PREVIEW]: errorReply(403, 'forbidden', 'Нет права на импорт.') } })
    await loaded()
    await previewFiles(user)
    expect(await screen.findByText('Нет права на импорт.')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Предпросмотр пакета' })).not.toBeInTheDocument()
    expect(checkButton()).toBeEnabled()
  })

  it('обрыв связи при проверке — «Нет связи с сервером.»', async () => {
    const { user } = renderSources({ routes: { [PREVIEW]: { networkError: true } } })
    await loaded()
    await previewFiles(user)
    expect(await screen.findByText('Нет связи с сервером.')).toBeInTheDocument()
  })

  it('«Отменить» и выбор других файлов убирают устаревший предпросмотр', async () => {
    const { user } = renderSources({ routes: { [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }) } })
    await loaded()
    await previewFiles(user)
    await user.click(await screen.findByRole('button', { name: 'Отменить' }))
    expect(screen.queryByRole('heading', { name: 'Предпросмотр пакета' })).not.toBeInTheDocument()

    await user.click(checkButton())
    await screen.findByRole('heading', { name: 'Предпросмотр пакета' })
    await user.upload(fileInput(), [csv('notes.csv')])
    expect(screen.queryByRole('heading', { name: 'Предпросмотр пакета' })).not.toBeInTheDocument()
  })
})

describe('SourcesPage: принятие пакета (commit)', () => {
  it('принятие: POST commit по batch_id, итог, сброс формы и обновлённая история', async () => {
    const after = [
      makeSource({ batches: [makeBatch({ id: 'batch-7-full', new_records: 119 }), makeBatch()] }),
      IMPORT_SOURCE,
    ]
    const { user, fetch } = renderSources({
      routes: {
        [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }),
        [COMMIT]: reply({ batch_id: 'batch-7', status: 'committed', report: makeReport() }),
      },
    })
    await loaded()
    await previewFiles(user)
    fetch.routes[`GET ${ORG}/sources`] = reply({ data: after })
    await user.click(await screen.findByRole('button', { name: /^Принять пакет/ }))

    expect(await screen.findByText('Принято новых записей: 119.')).toBeInTheDocument()
    expect(fetch.callsTo('POST', `${ORG}/imports/batch-7/commit`)).toHaveLength(1)
    // тело не нужно: сервер принимает ровно тот пакет, что проверял
    expect(fetch.callsTo('POST', `${ORG}/imports/batch-7/commit`)[0].body).toBeUndefined()
    expect(screen.queryByRole('heading', { name: 'Предпросмотр пакета' })).not.toBeInTheDocument()
    expect(screen.getByText('файлы не выбраны')).toBeInTheDocument()
    expect(await screen.findByRole('row', { name: /batch-7-/ })).toHaveTextContent('119')
    expect(fetch.callsTo('GET', `${ORG}/sources`)).toHaveLength(2)
  })

  it('конфликт при принятии (сервер перепроверил пакет) — 409 текстом, предпросмотр остаётся', async () => {
    const { user } = renderSources({
      routes: {
        [PREVIEW]: reply({ batch_id: 'batch-7', report: makeReport() }),
        [COMMIT]: errorReply(409, 'import_rejected', 'Пакет не принят: есть ошибки или конфликты.', 'conflict'),
      },
    })
    await loaded()
    await previewFiles(user)
    await user.click(await screen.findByRole('button', { name: /^Принять пакет/ }))
    expect(await screen.findByText('Пакет не принят: есть ошибки или конфликты.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Предпросмотр пакета' })).toBeInTheDocument()
    await waitFor(() => expect(commitButton()).toBeEnabled())
  })
})
