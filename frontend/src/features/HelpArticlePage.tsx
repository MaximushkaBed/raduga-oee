/**
 * Статья справки — `/help/:slug`: текст и переходы к действиям.
 * Данные: `GET /api/v1/help/articles/{slug}`. Статью читает любой участник, а кнопка действия активна
 * только при праве из `/capabilities`; иначе рядом названы роли, которым действие доступно
 * (ТЗ, help_and_demo.md). Сервер всё равно проверит доступ на целевом экране.
 */
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { Shell } from '../app/Shell'
import { useSession } from '../app/session'
import { api, qs } from '../shared/api'
import { date } from '../shared/format'
import { IconBack } from '../shared/icons'
import { useAsync } from '../shared/useAsync'
import { Empty, PageState } from './common'
import { isAppPath, type Article, type RelatedAction } from './help/help'

export function HelpArticlePage() {
  const { slug = '' } = useParams()
  const article = useAsync(() => api.get<Article>(`/api/v1/help/articles/${encodeURIComponent(slug)}`), [slug])
  const [search] = useSearchParams()
  const catalog = `/help${qs({ q: search.get('q') })}`
  const back = <Link to={catalog}>Помощь</Link>
  const a = !article.loading && !article.error ? article.data : null

  if (!a)
    return (
      <Shell crumbs={[back]}>
        {article.error?.status === 404 ? (
          <Empty
            title="Статья не найдена"
            text={
              <>
                Возможно, её переименовали. <Link to={catalog}>Открыть все инструкции</Link>.
              </>
            }
          />
        ) : (
          <PageState error={article.error} onRetry={() => void article.reload()} />
        )}
      </Shell>
    )

  const actions = a.related_actions.filter((x) => isAppPath(x.path))
  return (
    <Shell crumbs={[back, a.title]}>
      <Link to={catalog} className="back link">
        <IconBack /> Все инструкции
      </Link>
      <div className="page-head">
        <div>
          <h1>{a.title}</h1>
          <div className="subtitle">{a.summary}</div>
        </div>
      </div>
      <article className="help-article">
        {a.content.map((p, i) => (
          <p key={i}>{p}</p>
        ))}
        <p className="muted small">
          Редакция {a.version} от {date(a.updated_at)}
        </p>
      </article>
      {actions.length > 0 && (
        <section className="help-actions" aria-labelledby="help-actions">
          <h2 id="help-actions">Перейти к делу</h2>
          {actions.map((x) => (
            <ActionRow key={x.path + x.permission} action={x} />
          ))}
        </section>
      )}
    </Shell>
  )
}

/** Кнопка действия; без права — неактивна, и сказано, у каких ролей оно есть. */
function ActionRow({ action }: { action: RelatedAction }) {
  const { caps } = useSession()
  if (caps?.permissions[action.permission]?.any)
    return (
      <div className="help-action">
        <Link to={action.path} className="btn btn-primary">
          {action.title}
        </Link>
      </div>
    )
  return (
    <div className="help-action">
      <button type="button" className="btn btn-primary" disabled>
        {action.title}
      </button>
      <span className="muted small">
        {action.roles.length > 0
          ? `Недоступно в вашей роли. Действие доступно ролям: ${action.roles.join(', ')}.`
          : 'Недоступно в вашей роли.'}
      </span>
    </div>
  )
}
