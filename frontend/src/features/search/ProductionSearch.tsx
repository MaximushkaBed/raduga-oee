/** Поиск из шапки. Область выдачи и переход к каждому объекту определяет сервер. */
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api, orgUrl, qs } from '../../shared/api'
import { IconSearch } from '../../shared/icons'
import type { Capabilities } from '../../shared/types'
import { useAsync } from '../../shared/useAsync'
import { ErrorBox, Loading } from '../common'

const kinds = {
  machine: { label: 'Станок', permission: 'production.read' },
  shift: { label: 'Смена', permission: 'production.read' },
  event: { label: 'Событие', permission: 'evidence.read' },
  scenario: { label: 'Сценарий', permission: 'scenarios.read' },
}
interface SearchItem {
  kind: keyof typeof kinds
  id: string
  title: string
  machine: string
  source: string | null
  snippet: string
  link: string
}
interface Results {
  data: { items: SearchItem[]; total: number; next_cursor: string | null }
}
type Props = { org: string; caps: Capabilities }

/** Триггер доступен с клавиатуры и возвращает фокус после закрытия окна. */
export function ProductionSearch({ org, caps }: Props) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="btn btn-ghost production-search-trigger"
        aria-label="Поиск по производству"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <IconSearch />
        <span>Поиск по производству</span>
      </button>
      {open && (
        <SearchDialog
          org={org}
          caps={caps}
          onClose={() => {
            setOpen(false)
            trigger.current?.focus()
          }}
        />
      )}
    </>
  )
}

/** Запрос отправляется после паузы во вводе. При изменении текста старая выдача сразу исчезает. */
function SearchDialog({ org, caps, onClose }: Props & { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [params] = useSearchParams()
  const sources = caps.sources.filter((s) => s.kind !== 'demo')
  const [source, setSource] = useState(
    () => sources.find((s) => s.slug === params.get('source') && s.kind !== 'import')?.slug ?? '',
  )
  const [kind, setKind] = useState('')
  const [query, setQuery] = useState('')
  const [settled, setSettled] = useState('')
  const term = query.trim()
  useEffect(() => {
    const d = dialog.current
    if (d && !d.open) {
      if (typeof d.showModal === 'function') d.showModal()
      else d.setAttribute('open', '')
    }
    input.current?.focus()
  }, [])
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(term), 250)
    return () => window.clearTimeout(timer)
  }, [term])
  const url = orgUrl(org, '/search' + qs({ q: term, kind, source, limit: '10' }))
  return (
    <dialog
      ref={dialog}
      className="modal production-search"
      aria-labelledby="production-search-title"
      onClose={onClose}
    >
      <header className="modal-head">
        <h2 id="production-search-title">Поиск по производству</h2>
        <button
          type="button"
          className="btn btn-ghost search-close"
          aria-label="Закрыть"
          onClick={() => {
            if (typeof dialog.current?.close === 'function') dialog.current.close()
            else onClose()
          }}
        >
          ×
        </button>
      </header>
      <div className="modal-body">
        <label className="field search-input">
          <span className="sr-only">Поисковый запрос</span>
          <IconSearch />
          <input
            ref={input}
            type="search"
            value={query}
            maxLength={200}
            placeholder="Код, название или текст записи"
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="search-scope">
          <label className="field">
            Что искать
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Все объекты</option>
              {Object.entries(kinds)
                .filter(([, k]) => caps.permissions[k.permission]?.any)
                .map(([value, k]) => (
                  <option key={value} value={value}>
                    {k.label}
                  </option>
                ))}
            </select>
          </label>
          {sources.length > 0 && (
            <label className="field">
              Где искать
              <select value={source} onChange={(e) => setSource(e.target.value)}>
                <option value="">Импорты и сценарии</option>
                {sources.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {term &&
          (term === settled ? <SearchResults key={url} url={url} sources={sources} onOpen={onClose} /> : <Loading />)}
      </div>
    </dialog>
  )
}

/** При смене страницы сервер заново проверяет область. Курсоры предыдущих страниц нужны для возврата. */
function SearchResults({
  url,
  sources,
  onOpen,
}: {
  url: string
  sources: Capabilities['sources']
  onOpen: () => void
}) {
  const [pages, setPages] = useState<string[]>([])
  const cursor = pages[pages.length - 1]
  const { data, error, loading, reload } = useAsync(
    () => api.get<Results>(url + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')),
    [url, cursor],
  )
  const page = data?.data
  return (
    <div className="search-results" aria-live="polite">
      {loading ? (
        <Loading />
      ) : error ? (
        <ErrorBox error={error} onRetry={() => void reload()} />
      ) : (
        page && (
          <>
            <p className="muted small">
              {page.total ? `Найдено: ${page.total}` : 'Совпадений нет. Измените запрос или фильтры.'}
            </p>
            <ul>
              {page.items.map((item) => (
                <li key={item.kind + item.id}>
                  <Link to={item.link} onClick={onOpen}>
                    <span className="small muted">
                      {[
                        kinds[item.kind].label,
                        item.machine,
                        sources.find((s) => s.slug === item.source)?.title ?? item.source,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <strong>{item.title}</strong>
                    {item.snippet && !item.title.includes(item.snippet) && <span>{item.snippet}</span>}
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )
      )}
      {(pages.length > 0 || (!loading && !error && page?.next_cursor)) && (
        <div className="search-pages">
          <button
            type="button"
            className="btn"
            disabled={!pages.length || loading}
            onClick={() => setPages(pages.slice(0, -1))}
          >
            Назад
          </button>
          <span className="small">Страница {pages.length + 1}</span>
          <button
            type="button"
            className="btn"
            disabled={loading || !!error || !page?.next_cursor}
            onClick={() => {
              if (page?.next_cursor) setPages([...pages, page.next_cursor])
            }}
          >
            Дальше
          </button>
        </div>
      )}
    </div>
  )
}
