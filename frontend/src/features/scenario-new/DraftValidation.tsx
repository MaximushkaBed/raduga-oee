/**
 * Результат серверной проверки условий черновика: пока проверка не пройдена, запуск заблокирован.
 * Предупреждения не блокируют запуск, но показываются всегда.
 */
import type { Draft } from '../../shared/types'
import { fieldTitle } from './draft'

/** «Условия проверены» или список ошибок с подписями полей, затем предупреждения. */
export function DraftValidation({ validation }: { validation: Draft['validation'] }) {
  return (
    <div className={`validation ${validation.ok ? 'ok' : 'bad'}`} aria-live="polite">
      {validation.ok ? (
        <b>✓ Условия проверены</b>
      ) : (
        <>
          <b>Условия не прошли проверку — запуск заблокирован</b>
          <ul>
            {validation.errors.map((x, i) => (
              <li key={i}>
                {fieldTitle(x.field)}: {x.message}
              </li>
            ))}
          </ul>
        </>
      )}
      {validation.warnings.map((w, i) => (
        <div key={i} className="muted small">
          ⚠ {w.message}
        </div>
      ))}
    </div>
  )
}
