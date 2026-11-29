/**
 * Экран 04 «Замедление цикла» — `/shifts/:shiftId/cycles?source=…&episode=N`.
 * Данные: `GET /shifts/{id}/episodes/{N}` (эпизод, циклы, окно графика ±10 мин, записи об интервале);
 * наблюдения — `POST /notes`, правка своего наблюдения — `POST /notes/{id}/revisions`.
 *
 * Правила экрана:
 * - причина замедления не классифицируется автоматически: показываем сообщения станка и записи людей;
 * - норматив, изделие и гнёзда закрытой смены — контекст только для чтения;
 * - добавить наблюдение можно, только если сервер разрешил `notes_create` для этого станка;
 * - номер эпизода хранится в адресе, «К обзору смены» и «Все эпизоды» возвращают тот же источник.
 */
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession, useSourceParam } from '../app/session'
import { api, ApiError, orgUrl, qs } from '../shared/api'
import { date, dateTime, int, range, time, timeSec } from '../shared/format'
import { IconArrow, IconBack, IconChevron, IconMachine, IconUser } from '../shared/icons'
import type { Evidence } from '../shared/types'
import { useAsync } from '../shared/useAsync'
import { CyclesChart, type CycleRow } from './charts'
import { ErrorBox, Loading } from './common'

/** Запись об интервале: импортированная (станок, журнал мастера) или добавленная сотрудником с версиями. */
interface EpisodeEvidence extends Evidence {
  origin: 'import' | 'user'
  note_id?: string
  revision?: number
  author?: string | null
  created_at?: string | null
  editable?: boolean
}

interface EpisodeDetail {
  context: {
    shift_id: string
    shift: string
    machine: string
    product: string
    active_cavities: number
    ideal_cycle_s: number
    date: string
    source: string
    source_title: string
    shift_start: string
    shift_end: string
  }
  episode: {
    index: number
    start: string
    end: string
    first_cycle_no: number
    last_cycle_no: number
    cycles: number
    produced: number
    avg_duration_s: number
    ideal_cycle_s: number
    loss_seconds: number
    loss_units: number
  }
  total: number
  prev: number | null
  next: number | null
  method: string
  cycles: CycleRow[]
  window: { start: string; end: string }
  window_cycles: CycleRow[]
  evidence: EpisodeEvidence[]
  permissions: { notes_create: boolean; raw_read: boolean }
}

/** Сколько циклов эпизода показывать в таблице до «Показать все». */
const SHOWN = 6
const hms = (iso: string) => timeSec(iso)

/** Разбор одного эпизода замедления с листанием «предыдущий / следующий». */
export function EpisodePage() {
  const { shiftId } = useParams()
  const { org } = useSession()
  const [search] = useSearchParams()
  const source = useSourceParam(search)
  const navigate = useNavigate()
  const index = Number(search.get('episode') ?? '1')
  const {
    data: d,
    error,
    reload,
  } = useAsync(
    () => api.get<EpisodeDetail>(orgUrl(org!, `/shifts/${shiftId}/episodes/${index}`)),
    [org, shiftId, index],
  )
  const [showAll, setShowAll] = useState(false)
  const [formOpen, setFormOpen] = useState(false)

  // replace: листание эпизодов — одна запись в истории, «назад» сразу ведёт к обзору
  const go = (i: number) => {
    setShowAll(false)
    setFormOpen(false)
    navigate(`/shifts/${shiftId}/cycles${qs({ source, episode: String(i) })}`, { replace: true })
  }
  const overview = `/shifts/${shiftId}${qs({ source })}`
  const crumbs = [
    <Link key="s" to={overview}>
      Смена {d?.context.shift ?? ''}
    </Link>,
    'Циклы',
  ]

  if (error)
    return (
      <Shell crumbs={crumbs}>
        <ErrorBox error={error} />
      </Shell>
    )
  if (!d)
    return (
      <Shell crumbs={crumbs}>
        <Loading />
      </Shell>
    )

  const ep = d.episode
  const rows = showAll ? d.cycles : d.cycles.slice(0, SHOWN)

  return (
    <Shell crumbs={crumbs}>
      <Link className="back" to={overview}>
        <IconBack /> К обзору смены
      </Link>
      <div className="page-head">
        <div>
          <div className="title-row">
            <h1>Замедление цикла</h1>
            <span className="badge-warn">
              <i /> Замедление во время работы
            </span>
          </div>
          <div className="subtitle">
            Интервал:{' '}
            <b className="ink">
              {hms(ep.start)}–{hms(ep.end)}
            </b>
          </div>
        </div>
        <div className="episode-head-right">
          <div className="pickers" aria-label="Контекст смены (только просмотр)">
            <span className="chip-ro">{d.context.machine}</span>
            <span className="chip-ro">{d.context.product}</span>
            <span className="chip-ro">
              {d.context.active_cavities} гнезд{d.context.active_cavities < 5 ? 'а' : ''}
            </span>
            <span className="chip-ro">{date(d.context.date)}</span>
          </div>
          <div className="pager">
            <button
              className="btn btn-ghost icon-btn"
              disabled={d.prev === null}
              onClick={() => d.prev && go(d.prev)}
              aria-label="Предыдущий эпизод"
            >
              <IconBack />
            </button>
            <span>
              {ep.index} из {d.total}
            </span>
            <button
              className="btn btn-ghost icon-btn"
              disabled={d.next === null}
              onClick={() => d.next && go(d.next)}
              aria-label="Следующий эпизод"
            >
              <IconChevron />
            </button>
          </div>
        </div>
      </div>

      <section className="ep-stats">
        <div>
          <b>{Math.round(ep.avg_duration_s)} с</b>
          <span>Фактический цикл</span>
        </div>
        <div>
          <b>{ep.ideal_cycle_s} с</b>
          <span>Идеальный цикл</span>
        </div>
        <div>
          <b>{ep.cycles}</b>
          <span>Циклов</span>
        </div>
        <div>
          <b>{int(ep.produced)} шт</b>
          <span>Произведено</span>
        </div>
        <div>
          <b>{int(ep.loss_seconds / 60)} мин</b>
          <span>Потери идеального времени</span>
        </div>
        <div>
          <b>{int(ep.loss_units)} шт</b>
          <span>Эквивалент потери темпа</span>
        </div>
      </section>

      <section className="grid-2 ep-grid">
        <div className="panel">
          <h2>Длительность цикла в интервале</h2>
          <CyclesChart
            start={d.window.start}
            end={d.window.end}
            cycles={d.window_cycles}
            ideal={d.context.ideal_cycle_s}
            episodes={[{ index: ep.index, start: ep.start, end: ep.end, avg_duration_s: ep.avg_duration_s }]}
            label={`Циклы ${range(d.window.start, d.window.end)}`}
          />
          <div className="muted small">Показан эпизод и по 10 минут до и после него. {d.method}</div>

          <div className="panel-head cycles-head">
            <h2>Циклы</h2>
            <span className="muted small">
              Показаны {rows.length} из {d.cycles.length} циклов
            </span>
          </div>
          <table className="table compact">
            <thead>
              <tr>
                <th>№</th>
                <th>Завершение цикла</th>
                <th>Длительность цикла</th>
                <th>Выпуск</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.no}>
                  <td>{c.no}</td>
                  <td>{hms(c.end)}</td>
                  <td>{c.duration_s} с</td>
                  <td>{c.produced} шт</td>
                </tr>
              ))}
            </tbody>
          </table>
          {d.cycles.length > SHOWN && (
            <button className="link more" onClick={() => setShowAll((v) => !v)}>
              {showAll ? 'Свернуть' : `Показать все ${d.cycles.length}`}
            </button>
          )}
          <div className="footnote">Время в таблице — завершение цикла (так его передаёт контроллер).</div>
        </div>

        <aside className="panel side ep-side">
          {d.evidence.length === 0 ? (
            <>
              <h2>Причина не установлена</h2>
              <p className="muted">Сообщений контроллера и записей мастера об этом интервале нет.</p>
            </>
          ) : (
            <>
              <h2>Записи об интервале</h2>
              <p className="muted small">
                Причина замедления не классифицируется автоматически — это наблюдения людей и сообщения станка.
              </p>
              <ul className="evidence">
                {d.evidence.map((r) => (
                  <EvidenceItem
                    key={`${r.record_id}-${r.revision ?? 0}`}
                    r={r}
                    org={org!}
                    onSaved={() => reload(true)}
                  />
                ))}
              </ul>
            </>
          )}

          <h3>Что можно сделать</h3>
          {d.permissions.notes_create ? (
            formOpen ? (
              <NoteForm
                org={org!}
                shiftId={d.context.shift_id}
                day={d.context.date}
                initialStart={hms(ep.start)}
                initialEnd={hms(ep.end)}
                onCancel={() => setFormOpen(false)}
                onSaved={async () => {
                  setFormOpen(false)
                  await reload(true)
                }}
              />
            ) : (
              <button className="btn btn-primary" onClick={() => setFormOpen(true)}>
                Добавить наблюдение
              </button>
            )
          ) : (
            <p className="muted small">
              Добавлять наблюдения могут мастер, оператор, технолог, наладчик и ОТК этого станка.
            </p>
          )}
          <Link
            className="link all-episodes"
            to={`/shifts/${shiftId}${qs({ source, tab: 'cycles', episode: String(ep.index) })}`}
          >
            Все эпизоды <IconArrow />
          </Link>
        </aside>
      </section>
    </Shell>
  )
}

/**
 * Время из поля `<input type="time">` (ЧЧ:ММ или ЧЧ:ММ:СС) на дату смены → ISO с местным смещением
 * Алматы. Смещение фиксированное: перехода на летнее время в поясе нет.
 */
function toIso(day: string, hhmmss: string) {
  const t = hhmmss.length === 5 ? `${hhmmss}:00` : hhmmss
  return `${day}T${t}+05:00`
}

/**
 * Новое наблюдение об интервале. По умолчанию интервал — границы эпизода; сервер проверяет,
 * что он лежит внутри смены. Исходные данные станка не меняются — наблюдение хранится отдельно.
 */
function NoteForm({
  org,
  shiftId,
  day,
  initialStart,
  initialEnd,
  onCancel,
  onSaved,
}: {
  org: string
  shiftId: string
  day: string
  initialStart: string
  initialEnd: string
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const [start, setStart] = useState(initialStart)
  const [end, setEnd] = useState(initialEnd)
  const [comment, setComment] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await api.post(orgUrl(org, '/notes'), {
        shift_id: shiftId,
        start: toIso(day, start),
        end: toIso(day, end),
        comment,
      })
      await onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить наблюдение.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="note-form" onSubmit={submit}>
      <div className="note-times">
        <label>
          С
          <input type="time" step={1} value={start} onChange={(e) => setStart(e.target.value)} required />
        </label>
        <label>
          По
          <input type="time" step={1} value={end} onChange={(e) => setEnd(e.target.value)} required />
        </label>
      </div>
      <label className="comment">
        Что наблюдали
        <textarea
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          rows={3}
          maxLength={1000}
          required
          placeholder="Например: форма перегрелась, цикл увеличили вручную"
        />
      </label>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <div className="actions">
        <button className="btn btn-primary" disabled={saving || !comment.trim()}>
          {saving ? 'Сохранение…' : 'Сохранить наблюдение'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Отмена
        </button>
      </div>
      <p className="muted small">Наблюдение сохраняется с вашим именем. Исходные данные станка не меняются.</p>
    </form>
  )
}

/**
 * Запись об интервале. Своё наблюдение (`editable`) можно изменить: сохраняется новая версия,
 * `expected_revision` защищает от перезаписи параллельной правки, например из другой вкладки (сервер ответит 409).
 */
function EvidenceItem({ r, org, onSaved }: { r: EpisodeEvidence; org: string; onSaved: () => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(r.text)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save() {
    setSaving(true)
    setError(null)
    try {
      await api.post(orgUrl(org, `/notes/${r.note_id}/revisions`), { comment: text, expected_revision: r.revision })
      setEditing(false)
      await onSaved()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Не удалось сохранить.')
    } finally {
      setSaving(false)
    }
  }

  const who =
    r.kind === 'controller_message' ? 'Станок' : r.origin === 'user' ? (r.author ?? 'Сотрудник') : 'Мастер (журнал)'
  return (
    <li>
      <span className="ev-icon">{r.kind === 'controller_message' ? <IconMachine /> : <IconUser />}</span>
      <div className="ev-body">
        <b>
          {who} · {r.time ? timeSec(r.time) : `${time(r.start!)}–${time(r.end!)}`}
        </b>
        {editing ? (
          <>
            <textarea
              className="inline-edit"
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={3}
              maxLength={1000}
            />
            {error && <div className="alert alert-error small">{error}</div>}
            <div className="actions">
              <button className="btn btn-primary" onClick={save} disabled={saving || !text.trim() || text === r.text}>
                Сохранить новую версию
              </button>
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setEditing(false)
                  setText(r.text)
                }}
              >
                Отмена
              </button>
            </div>
          </>
        ) : (
          <span>{r.text}</span>
        )}
        <span className="muted small">
          {r.record_id}
          {r.origin === 'user' && r.created_at && <> · добавлено {dateTime(r.created_at)}</>}
          {r.revision && r.revision > 1 && <> · версия {r.revision}</>}
        </span>
      </div>
      {r.editable && !editing && (
        <button className="link" onClick={() => setEditing(true)}>
          Изменить
        </button>
      )}
    </li>
  )
}
