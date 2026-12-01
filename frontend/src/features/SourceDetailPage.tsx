/**
 * Экран 08 «Источник» — `/sources/:sourceSlug`: что загружено в источник и насколько данные полны.
 * Файлы сгруппированы по типам схемы (тип — по заголовку CSV, а не по имени). Строки видны только
 * с `sources.raw.read`, смены и потеря связи — с `production.read`: вместо недоступного сервер отдаёт
 * `null`, и экран так и подписывает, а не показывает ноль.
 */
import { Link, useParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, orgUrl, qs } from '../shared/api'
import { date, int, minutes, pct, range } from '../shared/format'
import { IconBack } from '../shared/icons'
import { plural } from '../shared/plural'
import { useAsync } from '../shared/useAsync'
import { PageState } from './common'
import { RawRecordsPanel } from './source/RawRecordsPanel'
import {
  duplicatesText,
  groupFiles,
  kindTitle,
  qualityScopeText,
  SCHEMAS,
  type SignalWarning,
  type SourceDetail,
} from './source/sourceFiles'

/** Подпись под числом смен: без права на производственные данные — почему их не видно. */
function shiftsSubText(prod: SourceDetail['production']): string {
  if (!prod) return 'видны с правом на производственные данные'
  const n = prod.signal_warnings.length
  return n ? `${n} с потерей связи` : 'потери связи нет'
}

/** Предупреждение о потере связи в смене: интервалы, покрытие и область сводки ОТК — из ответа сервера. */
function SignalWarningBox({ warning, source }: { warning: SignalWarning; source: string }) {
  const scope = qualityScopeText(warning.quality_scope)
  const intervals = warning.intervals
    .map((i) => range(i.start, i.end) + (i.open ? ' (связь ещё не восстановлена)' : ''))
    .join(', ')
  return (
    <div className="alert alert-warn">
      <b>
        {warning.machine} · {warning.shift} · {minutes(warning.no_signal_seconds)} без связи
      </b>
      <div className="small">
        {warning.intervals.length > 0 && `${date(warning.intervals[0].start)}, ${intervals}`}
        {warning.coverage != null && ` · покрытие планового времени ${pct(warning.coverage, 1)}`}
        {scope && ` · ${scope}`}
      </div>
      <Link className="link" to={`/shifts/${warning.shift_id}${qs({ source })}`}>
        Открыть смену {warning.shift}
      </Link>
    </div>
  )
}

export function SourceDetailPage() {
  const { sourceSlug } = useParams()
  const { org, caps } = useSession()
  const card = useAsync(
    () => api.get<SourceDetail>(orgUrl(org!, `/sources/${encodeURIComponent(sourceSlug!)}`)),
    [org, sourceSlug],
  )
  const crumbs = [
    <Link key="s" to="/sources">
      Источники
    </Link>,
    // название источника вместо технического slug, как только карточка загружена
    card.data?.title ?? sourceSlug ?? '',
  ]
  if (card.error || !card.data)
    return (
      <Shell crumbs={crumbs}>
        <PageState error={card.error} onRetry={() => void card.reload()} />
      </Shell>
    )

  const src = card.data
  const groups = groupFiles(src.files)
  const typeCount = groups.filter((g) => g.schema).length
  const prod = src.production
  const canRead = src.records_by_schema !== null
  const duplicates = duplicatesText(src.duplicate_records)

  return (
    <Shell crumbs={crumbs}>
      <div className="page-head">
        <div>
          <Link className="link" to="/sources">
            <IconBack /> К источникам
          </Link>
          <h1>{src.title}</h1>
          <div className="subtitle">
            {kindTitle(src.kind)} · {src.files.length ? 'Загружен' : 'Принятых файлов нет'}
          </div>
        </div>
      </div>

      <section className="kpis kpis-3">
        {/* production.shift_count / machine_count — смены источника на станках с production.read */}
        <div className="kpi">
          <span className="kpi-label">Смены</span>
          <b className="kpi-value">{int(prod?.shift_count)}</b>
          <span className="kpi-sub">{shiftsSubText(prod)}</span>
        </div>
        <div className="kpi">
          <span className="kpi-label">Станки</span>
          <b className="kpi-value">{int(prod?.machine_count)}</b>
          <span className="kpi-sub"> </span>
        </div>
        {/* files — CSV принятых пакетов; тип по заголовку файла (schema_type) */}
        <div className="kpi">
          <span className="kpi-label">Файлы CSV</span>
          <b className="kpi-value">{src.files.length}</b>
          <span className="kpi-sub">
            {typeCount} из {SCHEMAS.length} типов схемы
          </span>
        </div>
      </section>

      {prod && prod.signal_warnings.length > 0 && (
        <section className="panel">
          <h2>Неполные данные</h2>
          {prod.signal_warnings.map((w) => (
            <SignalWarningBox key={w.shift_id} warning={w} source={src.slug} />
          ))}
        </section>
      )}

      <section className="panel">
        <h2>Импортированные файлы</h2>
        {duplicates && <p className="muted small">{duplicates}</p>}
        {groups.length === 0 ? (
          <p className="muted">
            Принятых файлов нет.{' '}
            {(src.kind === 'import' || src.kind === 'showcase') && caps?.permissions['sources.import']?.any && (
              <>
                Загрузите CSV на странице <Link to="/sources">«Источники»</Link>.
              </>
            )}
          </p>
        ) : (
          <>
            {!canRead && (
              <p className="muted small">
                Содержимое строк доступно с правом на исходные данные — у вас виден только состав и статус.
              </p>
            )}
            {groups.map((g) => {
              const records = g.schema && src.records_by_schema ? src.records_by_schema[g.schema] : undefined
              return (
                <details key={g.title} className="file-group">
                  <summary>
                    <b>{g.title}</b>
                    {g.schema && <code className="muted"> {g.schema}</code>}
                    <span className="muted small">
                      {' '}
                      · {g.files.length} {plural(g.files.length, 'файл', 'файла', 'файлов')}
                      {records != null && ` · записей ${int(records)}`}
                    </span>
                  </summary>
                  <ul className="file-list small">
                    {g.files.map((f) => (
                      <li key={f.batch_id + f.filename}>
                        {f.filename}{' '}
                        <span className="muted">
                          · пакет {f.batch_id.slice(0, 8)}
                          {f.readable_records != null && ` · строк ${int(f.readable_records)}`}
                        </span>
                        {canRead && (f.readable_records ?? 0) > 0 && (
                          <RawRecordsPanel org={org!} source={src.slug} file={f} />
                        )}
                      </li>
                    ))}
                  </ul>
                </details>
              )
            })}
          </>
        )}
      </section>
    </Shell>
  )
}
