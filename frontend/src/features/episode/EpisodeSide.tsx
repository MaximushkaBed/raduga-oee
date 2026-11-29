/**
 * Боковая панель экрана 04: записи об интервале и «Что можно сделать». Причина замедления
 * не классифицируется автоматически — показываем сообщения станка и наблюдения людей.
 * Добавить наблюдение можно, только если сервер разрешил `notes_create` для этого станка.
 */
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { IconArrow } from '../../shared/icons'
import { EvidenceItem } from './EvidenceItem'
import { hms } from './notes'
import { NoteForm } from './NoteForm'
import type { EpisodeDetail } from './types'

/** Записи об интервале, форма наблюдения и ссылка на все эпизоды смены. */
export function EpisodeSide({
  detail,
  org,
  shiftId,
  source,
  formOpen,
  onFormOpen,
  onReload,
}: {
  detail: EpisodeDetail
  org: string
  shiftId: string | undefined
  source: string
  formOpen: boolean
  onFormOpen: (open: boolean) => void
  /** тихая перезагрузка эпизода после сохранения наблюдения или его версии */
  onReload: () => Promise<void>
}) {
  const ep = detail.episode
  return (
    <aside className="panel side ep-side">
      {detail.evidence.length === 0 ? (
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
            {detail.evidence.map((r) => (
              <EvidenceItem key={`${r.record_id}-${r.revision ?? 0}`} evidence={r} org={org} onSaved={onReload} />
            ))}
          </ul>
        </>
      )}

      <h3>Что можно сделать</h3>
      {detail.permissions.notes_create ? (
        formOpen ? (
          <NoteForm
            org={org}
            shiftId={detail.context.shift_id}
            day={detail.context.date}
            initialStart={hms(ep.start)}
            initialEnd={hms(ep.end)}
            onCancel={() => onFormOpen(false)}
            onSaved={async () => {
              onFormOpen(false)
              await onReload()
            }}
          />
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => onFormOpen(true)}>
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
  )
}
