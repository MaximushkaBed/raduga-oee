/**
 * Экран 14 «Помощь» — `/help`: инструкции с поиском и учебные демонстрации.
 * Данные: `GET /api/v1/help/articles?type=article&q=` — поиск по названию и описанию делает сервер;
 * без `type` каталог отдал бы и демонстрации. Запрос хранится в адресе (`?q=`), чтобы результат можно
 * было открыть по ссылке и вернуться к нему кнопкой «назад».
 * Демонстрации пока неактивны: экрана учебного тура (15) ещё нет (см. `help/help.ts`).
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { api, qs } from '../shared/api'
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
          <div className="subtitle">Разберитесь на примерах и настройте работу с данными</div>
        </div>
      </div>
      <label className="help-search">
        <span className="sr-only">Поиск по справке</span>
        <input
          type="search"
          value={text}
          maxLength={QUERY_MAX}
          placeholder="Что хотите узнать?"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <div className="help-grid">
        {/* при поиске демонстрации скрыты: сервер ищет только по опубликованным статьям */}
        {!q && <Demos />}
        <section aria-labelledby="help-articles">
          <h2 id="help-articles">Инструкции</h2>
          {list.data ? <Articles rows={list.data.data} query={q} /> : <PageState error={list.error} />}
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
        text={`По запросу «${query}» инструкций нет. Попробуйте другое слово, например «OEE» или «CSV».`}
      />
    )
  return (
    <ul className="help-list">
      {rows.map((a) => (
        <li key={a.id}>
          <Link to={`/help/${encodeURIComponent(a.slug)}`} className="help-row">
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

function Demos() {
  return (
    <section aria-labelledby="help-demos">
      <h2 id="help-demos">Попробовать на примере</h2>
      <p className="muted">Пошаговые демонстрации на отдельной копии учебных данных появятся на следующем этапе.</p>
      <ul className="help-list">
        {DEMOS.map((d) => (
          <li key={d.title} className="help-row help-demo">
            <span className="help-icon">
              <IconLayers />
            </span>
            <span className="help-row-text">
              <b>{d.title}</b>
              <span className="muted">
                {d.text} · {d.steps} {plural(d.steps, 'шаг', 'шага', 'шагов')}
              </span>
            </span>
            <button type="button" className="btn btn-primary" disabled title="Учебные сессии — следующий этап">
              Скоро
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
