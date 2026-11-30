/**
 * Полоска «как работать» на экране разбора остановок: три шага, что здесь делать. Её можно закрыть —
 * это личное удобство зрителя, поэтому запоминается в localStorage браузера (не на сервере); если
 * хранилище недоступно (приватное окно), полоска просто снова видна.
 */
import { useState } from 'react'

const KEY = 'raduga.events.howto.hidden'

function readHidden(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function HowTo() {
  const [hidden, setHidden] = useState(readHidden)
  if (hidden) return null
  const hide = () => {
    setHidden(true)
    try {
      localStorage.setItem(KEY, '1')
    } catch {
      // без хранилища полоска скрыта до перезагрузки — этого достаточно
    }
  }
  return (
    <section className="howto" aria-label="Как работать с разбором остановок">
      <ol>
        <li>
          <b>Выберите остановку</b> в списке слева — сначала те, что на проверке.
        </li>
        <li>
          <b>Сверьте доказательства:</b> сообщение станка, запись мастера и подсказку ИИ.
        </li>
        <li>
          <b>Сохраните причину</b> — остановка уйдёт из проверки, простой разложится по причинам.
        </li>
      </ol>
      <button type="button" className="btn btn-ghost" onClick={hide}>
        Понятно
      </button>
    </section>
  )
}
