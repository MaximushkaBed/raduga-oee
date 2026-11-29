/**
 * Результат серверной проверки условий черновика: пока проверка не пройдена, запуск заблокирован.
 * Предупреждения не блокируют запуск, но показываются всегда.
 *
 * Проверка относится к сохранённой версии черновика. Если условия уже поправили, а сохранить ещё
 * не успели (`stale`), прежний результат не показываем: ТЗ экрана 05 — «До результата нельзя
 * показывать успешную проверку». Вместо него — нейтральная подсказка, что проверка будет после сохранения.
 */
import type { Draft } from '../../shared/types'
import { fieldTitle } from './draft'

/** «Условия проверены», список ошибок с подписями полей и предупреждения — или «ждёт проверки». */
export function DraftValidation({ validation, stale = false }: { validation: Draft['validation']; stale?: boolean }) {
  if (stale)
    return (
      <div className="validation pending" aria-live="polite">
        <b>Условия изменены — проверка после сохранения</b>
      </div>
    )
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
