/**
 * Вход личной учётной записью (`POST /api/v1/auth/login`). Сессия приходит httpOnly-cookie (ADR-0007),
 * после входа перечитываем `/me` и `/capabilities` и возвращаемся туда, откуда отправил `RequireAuth`.
 * На стенде жюри сначала доступен учебный вход «Мастер / Руководитель / Админ» без пароля (`app/DemoRoleSwitch.tsx`).
 */
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useSession } from '../app/session'
import { isDemoAvailable } from '../app/demoSession'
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

  const [demoAvailable, setDemoAvailable] = useState<boolean | null>(null)
  const [staffLogin, setStaffLogin] = useState(false)

  useEffect(() => {
    let active = true
    void isDemoAvailable().then((available) => {
      if (active) setDemoAvailable(available)
    })
    return () => {
      active = false
    }
  }, [])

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
      <section className="login-card">
        <div className="brand">
          <IconLogo />
          <span>Радуга</span>
        </div>
        <h1>Вход</h1>
        {demoAvailable && <DemoRoleSwitch place="login" />}
        {demoAvailable !== false && (
          <button
            type="button"
            className="btn btn-ghost"
            aria-expanded={staffLogin}
            onClick={() => setStaffLogin(!staffLogin)}
          >
            Вход для сотрудников
          </button>
        )}
        {(demoAvailable === false || staffLogin) && (
          <form className="staff-login" onSubmit={submit}>
            <label>
              Логин
              <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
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
          </form>
        )}
        <Link to="/help" className="link">
          Открыть учебные примеры
        </Link>
      </section>
    </div>
  )
}
