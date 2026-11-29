/**
 * Экран 08 «Источник» — `/sources/:sourceSlug`: что загружено в источник и насколько данные полны.
 * Данные: `GET /sources` (источник и его пакеты), `GET /shifts?source=` (смены и неполные из них),
 * `GET /shifts/{id}/analysis` для неполных смен (покрытие и интервалы без связи), по кнопке —
 * `GET /sources/{source}/records?schema=` (исходные строки).
 *
 * Правила (ТЗ экрана 08):
 * - файлы принятых пакетов сгруппированы по семи типам схемы, раскрытие показывает настоящие строки;
 * - «Открыть записи» — только с правом `sources.raw.read`; без него видны состав и статус, не содержимое;
 * - неполная смена показана предупреждением с длительностью и интервалами «без связи» и покрытием
 *   планового времени — это то, почему у неё нет полного OEE (экран 09);
 * - всё считается по доступной области: сервер не отдаёт смены и строки чужих станков.
 */
import { Link, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, dateTime, minutes, pct, range } from '../shared/format'
import { IconBack } from '../shared/icons'
import type { Analysis, ShiftSummary } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { Empty, ErrorBox, Loading } from './common'
import { RawRecordsPanel } from './source/RawRecordsPanel'
import { groupFiles, kindTitle, SCHEMAS, type SourceBatch } from './source/sourceFiles'

interface SourceInfo {
  slug: string
  title: string
  kind: string
  batches: SourceBatch[]
}

/** Предупреждение о неполной смене: интервалы без связи и покрытие — из её анализа. */
function IncompleteShift({ org, shift, source }: { org: string; shift: ShiftSummary; source: string }) {
  const a = useAsync(() => api.get<Analysis>(orgUrl(org, `/shifts/${shift.id}/analysis`)), [org, shift.id])
  const gaps = a.data?.states.filter((s) => s.state === 'NO_SIGNAL') ?? []
  return (
    <div className="alert alert-warn">
      <b>
        {shift.external_id} · {minutes(shift.no_signal_seconds)} без связи
      </b>
      <div className="small">
        {date(shift.date)}
        {gaps.length > 0 && `, ${gaps.map((g) => range(g.start, g.end)).join(', ')}`}
        {a.data?.metrics.coverage != null && ` · покрытие планового времени ${pct(a.data.metrics.coverage, 1)}`}
        {a.data &&
          a.data.metrics.quality_scope !== 'whole_shift' &&
          ' · сводка качества — только по зарегистрированным циклам'}
      </div>
      <Link className="link" to={`/shifts/${shift.id}${qs({ source })}`}>
        Открыть смену {shift.external_id}
      </Link>
    </div>
  )
}

export function SourceDetailPage() {
  const { sourceSlug } = useParams()
  const { org, caps } = useSession()
  const list = useAsync(() => api.get<{ data: SourceInfo[] }>(orgUrl(org!, '/sources')), [org])
  // Технический администратор без производственной роли видит состав источника, но не смены (ТЗ экрана 08):
  // без права смены не запрашиваем, чтобы не показывать ему ошибку доступа вместо спокойной подписи.
  const canSeeShifts = caps?.permissions['production.read']?.any ?? false
  const shifts = useAsync(
    () =>
      canSeeShifts
        ? api.get<{ data: ShiftSummary[] }>(orgUrl(org!, `/shifts${qs({ source: sourceSlug })}`))
        : Promise.resolve(null),
    [org, sourceSlug, canSeeShifts],
  )
  const crumbs = [
    <Link key="s" to="/sources">
      Источники
    </Link>,
    sourceSlug ?? '',
  ]
  if (list.error)
    return (
      <Shell crumbs={crumbs}>
        <ErrorBox error={list.error} />
      </Shell>
    )
  if (!list.data)
    return (
      <Shell crumbs={crumbs}>
        <Loading />
      </Shell>
    )
  const src = list.data.data.find((s) => s.slug === sourceSlug)
  if (!src)
    return (
      <Shell crumbs={crumbs}>
        <Empty title="Источник не найден" text="Такого источника нет в организации или он вам недоступен." />
      </Shell>
    )

  const committed = src.batches.filter((b) => b.status === 'committed')
  const groups = groupFiles(src.batches)
  const fileCount = groups.reduce((n, g) => n + g.files.length, 0)
  const typeCount = groups.filter((g) => g.schema).length
  const rows = shifts.data?.data ?? []
  const machines = new Set(rows.map((r) => r.machine))
  const incomplete = rows.filter((r) => !r.complete && !r.incomplete_reasons.includes('shift_open'))
  const canRead = caps?.permissions['sources.raw.read']?.any ?? false
  const first = rows.find((r) => r.external_id === 'S01') ?? rows[0]

  return (
    <Shell crumbs={crumbs}>
      <div className="page-head">
        <div>
          <Link className="link" to="/sources">
            <IconBack /> К источникам
          </Link>
          <h1>{src.title}</h1>
          <div className="subtitle">
            {kindTitle(src.kind)} · {committed.length ? 'Загружен' : 'Пакеты ещё не приняты'}
            {committed[0]?.committed_at && ` · последний пакет ${dateTime(committed[0].committed_at)}`}
          </div>
        </div>
      </div>

      <section className="kpis kpis-3">
        <div className="kpi">
          <span className="kpi-label">Смены</span>
          <b className="kpi-value">{!canSeeShifts ? '—' : shifts.data ? rows.length : '…'}</b>
          <span className="kpi-sub">
            {!canSeeShifts
              ? 'видны с правом на производственные данные'
              : !shifts.data
                ? ' '
                : incomplete.length
                  ? `${incomplete.length} с неполными данными`
                  : 'все полные'}
          </span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Станки</span>
          <b className="kpi-value">{!canSeeShifts ? '—' : shifts.data ? machines.size : '…'}</b>
          <span className="kpi-sub">{Array.from(machines).sort().join(', ') || ' '}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Файлы CSV</span>
          <b className="kpi-value">{fileCount}</b>
          <span className="kpi-sub">
            {typeCount} из {SCHEMAS.length} типов схемы
          </span>
        </div>
      </section>
      {shifts.error && <ErrorBox error={shifts.error} />}

      {incomplete.length > 0 && (
        <section className="panel">
          <h2>Неполные данные</h2>
          {incomplete.map((s) => (
            <IncompleteShift key={s.id} org={org!} shift={s} source={src.slug} />
          ))}
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>Импортированные файлы</h2>
          {first && (
            <Link className="link" to={`/shifts/${first.id}${qs({ source: src.slug })}`}>
              Открыть {first.external_id}
            </Link>
          )}
        </div>
        {groups.length === 0 ? (
          <p className="muted">
            Принятых файлов нет. Загрузите CSV на странице <Link to="/sources">«Источники»</Link>.
          </p>
        ) : (
          <>
            {!canRead && (
              <p className="muted small">
                Содержимое строк доступно с правом на исходные данные — у вас виден только состав и статус.
              </p>
            )}
            {groups.map((g) => (
              <details key={g.title} className="file-group">
                <summary>
                  <b>{g.title}</b>
                  {g.schema && <code className="muted"> {g.schema}</code>}
                  <span className="muted small">
                    {' '}
                    · {g.files.length} {g.files.length === 1 ? 'файл' : g.files.length < 5 ? 'файла' : 'файлов'}
                  </span>
                </summary>
                <ul className="file-list small">
                  {g.files.map((f) => (
                    <li key={f.batchId + f.filename}>
                      {f.filename}{' '}
                      <span className="muted">
                        · пакет {f.batchId.slice(0, 8)} · {dateTime(f.committedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
                {canRead && g.schema && <RawRecordsPanel org={org!} source={src.slug} schema={g.schema} />}
              </details>
            ))}
          </>
        )}
      </section>
    </Shell>
  )
}
