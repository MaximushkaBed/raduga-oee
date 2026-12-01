/**
 * Вход личной учётной записью (`POST /api/v1/auth/login`). Сессия приходит httpOnly-cookie (ADR-0007),
 * после входа перечитываем `/me` и `/capabilities` и возвращаемся туда, откуда отправил `RequireAuth`.
 * На стенде жюри ниже формы — учебный вход «Мастер / Руководитель / Админ» без пароля (`app/DemoRoleSwitch.tsx`).
 */
import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useSession } from '../app/session'
import { DemoRoleSwitch } from '../app/DemoRoleSwitch'
import { api, errorText } from '../shared/api'
import { IconLogo } from '../shared/icons'

/** Экран входа (`/login`). */
export function LoginPage() {
  const { refresh } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: string } | null)?.from
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    try {
      await api.post('/api/v1/auth/login', { username, password })
      await refresh()
      // только свой путь: «//host» браузер понял бы как другой сайт (open redirect)
      navigate(from && from.startsWith('/') && !from.startsWith('//') ? from : '/', { replace: true })
    } catch (err) {
      setError(errorText(err, 'Не удалось войти.'))
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="brand">
          <IconLogo />
          <span>Радуга</span>
        </div>
        <h1>Вход</h1>
        <p className="muted">Личная учётная запись сотрудника.</p>
        <label>
          Логин
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
            autoFocus
          />
        </label>
        <label>
          Пароль
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          {pending ? 'Вход…' : 'Войти'}
        </button>
        <DemoRoleSwitch place="login" />
        <Link to="/help" className="link">
          Открыть учебные примеры
        </Link>
      </form>
    </div>
  )
}
