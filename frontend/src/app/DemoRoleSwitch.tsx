/**
 * Кнопки «Мастер / Руководитель / Админ» учебного входа (стенд жюри, `app/demoSession.ts`).
 *
 * На экране входа — блок «Учебный стенд», показывается, только если сервер включил режим.
 * В меню профиля — смена учебной роли, только внутри учебной сессии. После смены роли
 * перечитываются `/me` и разрешения и открывается стартовый экран новой роли: адрес прежнего экрана
 * мог быть недоступен ей.
 */
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { saveOrg, useSession } from './session'
import { DEMO_ROLES, demoErrorText, isDemoAvailable, startDemoSession, type DemoRole } from './demoSession'

export function DemoRoleSwitch({ place, current }: { place: 'login' | 'menu'; current?: string[] }) {
  const { refresh } = useSession()
  const navigate = useNavigate()
  // в меню переключатель показывают только внутри учебной сессии — режим заведомо включён
  const [available, setAvailable] = useState(place === 'menu')
  const [busy, setBusy] = useState<DemoRole | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (place !== 'login') return
    let alive = true
    void isDemoAvailable().then((ok) => alive && setAvailable(ok))
    return () => {
      alive = false
    }
  }, [place])

  if (!available) return null

  const choose = async (role: DemoRole) => {
    setBusy(role)
    setError(null)
    try {
      const org = await startDemoSession(role)
      saveOrg(org)
      await refresh()
      navigate('/', { replace: true })
    } catch (e) {
      setError(demoErrorText(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className={`demo-switch demo-switch-${place}`} aria-label="Учебный вход без пароля">
      {place === 'login' ? (
        <>
          <h2>Учебный стенд</h2>
          <p className="muted">Вход без пароля в отдельную учебную организацию — рабочие данные не затрагиваются.</p>
        </>
      ) : (
        <span className="muted small">Учебная роль</span>
      )}
      <div className="demo-switch-roles">
        {DEMO_ROLES.map((r) => {
          const active = current?.includes(r.role) ?? false
          return (
            <button
              key={r.role}
              type="button"
              className={`btn ${active ? 'btn-primary' : 'btn-ghost'}`}
              aria-pressed={place === 'menu' ? active : undefined}
              title={r.hint}
              aria-label={r.title}
              aria-describedby={place === 'login' ? `demo-hint-${r.role}` : undefined}
              disabled={busy !== null || active}
              onClick={() => void choose(r.role)}
            >
              <span>{busy === r.role ? 'Вход…' : r.title}</span>
              {place === 'login' && (
                <span className="muted small" id={`demo-hint-${r.role}`}>
                  {r.hint}
                </span>
              )}
            </button>
          )
        })}
      </div>
      {error && (
        <p className="alert alert-error" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}
