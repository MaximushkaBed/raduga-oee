/**
 * Экран 14 «Помощь» — `/help`: инструкции с поиском и учебные демонстрации.
 * Данные: `GET /api/v1/help/articles?type=article&q=` — поиск по названию и описанию делает сервер;
 * без `type` каталог отдал бы и демонстрации. Запрос хранится в адресе (`?q=`), чтобы результат можно
 * было открыть по ссылке и вернуться к нему кнопкой «назад».
 * Из демонстраций работают туры S01 и S10 (экран 15, `TourPage`), остальные помечены «скоро».
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, errorText, qs } from '../shared/api'
import {
  IconBell,
  IconChevron,
  IconHelp,
  IconLayers,
  IconOverview,
  IconSpark,
  IconUpload,
  IconUser,
} from '../shared/icons'
import { plural } from '../shared/plural'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { startTour, stepPath, type TourKind } from './tour/tour'
import { DEMOS, QUERY_MAX, SEARCH_DELAY_MS, type ArticleList, type ArticleSummary } from './help/help'

/** Значок статьи по slug; новая статья без своего значка получает общий. */
const ARTICLE_ICON: Record<string, ReactNode> = {
  oee: <IconOverview />,
  'csv-import': <IconUpload />,
  members: <IconUser />,
  'stop-review': <IconBell />,
  'chatgpt-connection': <IconSpark />,
}

/** Каталог справки. */
export function HelpPage() {
  const [search, setSearch] = useSearchParams()
  const q = search.get('q') ?? ''
  const [text, setText] = useState(q)
  // строка поиска уходит в адрес с паузой, иначе каждая буква — новый запрос и новая запись истории
  useEffect(() => {
    if (text.trim() === q) return
    const t = setTimeout(() => setSearch(text.trim() ? { q: text.trim() } : {}, { replace: true }), SEARCH_DELAY_MS)
    return () => clearTimeout(t)
  }, [text, q, setSearch])
  // «назад» в браузере меняет адрес — поле ввода следует за ним, а не возвращает старый запрос
  useEffect(() => setText((prev) => (prev.trim() === q ? prev : q)), [q])

  const list = useAsync(() => api.get<ArticleList>(`/api/v1/help/articles${qs({ type: 'article', q })}`), [q])

  return (
    <Shell crumbs={['Помощь']}>
      <div className="page-head">
        <div>
          <h1>Демонстрации и инструкции</h1>
        </div>
      </div>
      <label className="help-search">
        <span className="sr-only">Поиск по справке</span>
        <input
          type="search"
          value={text}
          maxLength={QUERY_MAX}
          placeholder="Поиск инструкций"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="help-grid">
        {/* при поиске демонстрации скрыты: сервер ищет только по опубликованным статьям */}
        {!q && <Demos />}
        <section aria-labelledby="help-articles">
          <h2 id="help-articles">Инструкции</h2>
          {list.data && !list.loading && !list.error ? (
            <Articles rows={list.data.data} query={q} />
          ) : (
            <PageState error={list.error} onRetry={() => void list.reload()} />
          )}
        </section>
      </div>
    </Shell>
  )
}

function Articles({ rows, query }: { rows: ArticleSummary[]; query: string }) {
  if (rows.length === 0)
    return (
      <Empty
        title="Ничего не нашлось"
        text={query ? `По запросу «${query}» инструкций нет. Попробуйте «OEE» или «CSV».` : 'Инструкций пока нет.'}
      />
    )
  return (
    <ul className="help-list">
      {rows.map((a) => (
        <li key={a.id}>
          <Link to={`/help/${encodeURIComponent(a.slug)}${qs({ q: query || null })}`} className="help-row">
            <span className="help-icon">{ARTICLE_ICON[a.slug] ?? <IconHelp />}</span>
            <span className="help-row-text">
              <b>{a.title}</b>
              <span className="muted">{a.summary}</span>
            </span>
            <IconChevron aria-hidden="true" />
          </Link>
        </li>
      ))}
    </ul>
  )
}

/**
 * Демонстрации. «Начать» открывает или возобновляет личную копию тура (повторный старт сервер
 * не дублирует) и ведёт на её текущий шаг; без права `demos.use` кнопка неактивна.
 */
function Demos() {
  const { org, caps } = useSession()
  const navigate = useNavigate()
  const canUse = !!caps?.permissions['demos.use']?.any
  const [opening, setOpening] = useState<TourKind | null>(null)
  const [error, setError] = useState('')

  async function start(kind: TourKind) {
    setOpening(kind)
    setError('')
    try {
      const tour = await startTour(org!, kind)
      navigate(stepPath(tour.id, tour.current_step))
    } catch (e) {
      setError(errorText(e, 'Не удалось открыть демонстрацию.'))
      setOpening(null)
    }
  }

  return (
    <section aria-labelledby="help-demos">
      <h2 id="help-demos">Попробовать на примере</h2>
      <p className="muted">Демонстрации работают на отдельной копии учебных данных — рабочие смены не меняются.</p>
      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      <ul className="help-list">
        {DEMOS.map((d) => (
          <li key={d.title} className="help-row help-demo">
            <span className="help-icon">
              <IconLayers />
            </span>
            <span className="help-row-text">
              <b>{d.title}</b>
              <span className="muted">
                {d.text}
                {d.steps !== undefined && ` · ${d.steps} ${plural(d.steps, 'шаг', 'шага', 'шагов')}`}
              </span>
            </span>
            {d.tour ? (
              <button
                type="button"
                className="btn btn-primary"
                aria-label={`Начать: ${d.title}`}
                onClick={() => d.tour && void start(d.tour)}
                disabled={opening !== null || !canUse}
                title={canUse ? undefined : 'Нет права на учебные сессии в этой организации'}
              >
                {opening === d.tour ? 'Открываем…' : 'Начать'}
              </button>
            ) : d.to ? (
              <Link className="btn btn-primary" to={d.to} aria-label={`Смотреть: ${d.title}`}>
                Смотреть
              </Link>
            ) : (
              <button type="button" className="btn btn-primary" disabled title="Этот пример — следующий этап">
                Скоро
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
