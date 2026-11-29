/** Боковая колонка экрана 16 «Требует внимания»: что сервер отметил по сменам дня, со ссылкой на смену. */
import { Link } from 'react-router-dom'
import { IconArrow } from '../../shared/icons'
import type { AttentionItem } from './types'

/** Пустой список от сервера означает, что все смены выполнили задание. */
export function AttentionAside({ items, shiftUrl }: { items: AttentionItem[]; shiftUrl: (shiftId: string) => string }) {
  return (
    <aside className="panel side summary-side">
      {items.length === 0 ? (
        <>
          <div className="eyebrow ok">Всё в норме</div>
          <h3>Все смены выполнили задание</h3>
        </>
      ) : (
        items.map((a) => (
          <div className="attention" key={a.shift_id + a.kind}>
            <div className="eyebrow">Требует внимания</div>
            <h3>{a.title}</h3>
            <p>{a.text}</p>
            <Link className="link" to={shiftUrl(a.shift_id)}>
              Открыть {a.shift} <IconArrow />
            </Link>
          </div>
        ))
      )}
    </aside>
  )
}
