/**
 * Принятие приглашения — `/invite/:token` (открывается без входа).
 * Данные: `GET /api/v1/invitations/lookup?token=…` (организация, роли, срок); действия —
 * `POST /invitations/accept` (своей учётной записью, если уже вошли) или `POST /invitations/accept-new`
 * (создать учётную запись и сразу войти). Ссылка одноразовая: после принятия или отзыва lookup вернёт ошибку.
 */
import { useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useSession } from '../app/session'
import { api, errorText } from '../shared/api'
import { dateTime } from '../shared/format'
import { IconLogo } from '../shared/icons'
import { useAsync } from '../shared/useAsync'

interface Lookup {
  organization: string
  label: string | null
  expires_at: string
  assignments: { role_title: string; scope_text: string }[]
}

/** `/invite/:token` — принять приглашение: своей учётной записью или создав новую. */
export function InvitePage() {
  const { token } = useParams()
  const { me, refresh } = useSession()
  const navigate = useNavigate()
  const info = useAsync(
    () => api.get<Lookup>(`/api/v1/invitations/lookup?token=${encodeURIComponent(token ?? '')}`),
    [token],
  )
  const [form, setForm] = useState({ display_name: '', username: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function acceptExisting() {
    setBusy(true)
    setError(null)
    try {
      await api.post('/api/v1/invitations/accept', { token })
      await refresh()
      navigate('/', { replace: true })
    } catch (e) {
      setError(errorText(e, 'Не удалось принять приглашение.'))
    } finally {
      setBusy(false)
    }
  }

  async function createAccount(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await api.post('/api/v1/invitations/accept-new', { token, ...form })
      await refresh()
      navigate('/', { replace: true })
    } catch (err) {
      setError(errorText(err, 'Не удалось создать учётную запись.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login">
      <div className="login-card invite-card">
        <div className="brand">
          <IconLogo />
          <span>Радуга</span>
        </div>
        {info.error && (
          <>
            <h1>Приглашение недоступно</h1>
            <div className="alert alert-error" role="alert">
              {info.error.message}
            </div>
            <p className="muted">Попросите владельца или администратора организации прислать новую ссылку.</p>
            <Link className="link" to={me ? '/' : '/login'}>
              {me ? 'К рабочему экрану' : 'Ко входу'}
            </Link>
          </>
        )}
        {!info.data && !info.error && <p className="muted">Проверка приглашения…</p>}
        {info.data && (
          <>
            <h1>Приглашение в «{info.data.organization}»</h1>
            <ul className="ro-list">
              {info.data.assignments.map((a, i) => (
                <li key={i}>
                  <b>{a.role_title}</b> · {a.scope_text}
                </li>
              ))}
            </ul>
            <p className="muted small">Ссылка действует до {dateTime(info.data.expires_at)} и срабатывает один раз.</p>
            {me ? (
              <>
                <p>
                  Вы вошли как <b>{me.user.display_name}</b>.
                </p>
                <button type="button" className="btn btn-primary" onClick={acceptExisting} disabled={busy}>
                  Принять приглашение
                </button>
              </>
            ) : (
              <form onSubmit={createAccount} className="invite-form">
                <p className="muted">Создайте личную учётную запись сотрудника.</p>
                <label>
                  Имя и фамилия
                  <input
                    value={form.display_name}
                    onChange={(e) => setForm({ ...form, display_name: e.target.value })}
                    required
                    maxLength={128}
                    autoComplete="name"
                  />
                </label>
                <label>
                  Логин
                  <input
                    value={form.username}
                    onChange={(e) => setForm({ ...form, username: e.target.value })}
                    required
                    maxLength={64}
                    autoComplete="username"
                  />
                </label>
                <label>
                  Пароль (не короче 8 символов)
                  <input
                    type="password"
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    required
                    minLength={8}
                    autoComplete="new-password"
                  />
                </label>
                <button type="submit" className="btn btn-primary" disabled={busy}>
                  {busy ? 'Создание…' : 'Создать учётную запись и войти'}
                </button>
                <p className="muted small">
                  Уже есть учётная запись?{' '}
                  <Link to="/login" state={{ from: `/invite/${token}` }}>
                    Войдите
                  </Link>
                  , чтобы принять приглашение.
                </p>
              </form>
            )}
            {error && (
              <div className="alert alert-error" role="alert">
                {error}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
