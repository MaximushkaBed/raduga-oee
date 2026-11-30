/**
 * «Требует внимания» на экране 16: карточки по отметкам сервера (`attention[]`) с конкретикой из строки
 * смены — сколько не хватило, сколько не было связи. Без отметок — одна строка итога дня.
 */
import { Link } from 'react-router-dom'
import { IconArrow } from '../../shared/icons'
import type { AttentionItem, SummaryRow, Totals } from './types'
import { attentionCard, noAttentionText } from './view'

export function AttentionCards({
  items,
  rows,
  totals,
  shiftUrl,
}: {
  items: AttentionItem[]
  rows: SummaryRow[]
  totals: Totals
  shiftUrl: (shiftId: string) => string
}) {
  if (items.length === 0)
    return (
      <p className="summary-calm">
        <span className="status status-ok">
          <i /> {noAttentionText(totals)}
        </span>
      </p>
    )
  return (
    <section aria-labelledby="summary-attention">
      <h2 id="summary-attention">Требует внимания</h2>
      <div className="summary-cards">
        {items.map((item) => {
          const card = attentionCard(item, rows)
          return (
            <article key={card.key} className={`summary-card ${card.tone}`}>
              <span className="summary-card-kind">{card.label}</span>
              <b className="summary-card-who">{card.who}</b>
              <span>{card.detail}</span>
              <Link className="link" to={shiftUrl(card.shiftId)}>
                Открыть смену <IconArrow />
              </Link>
            </article>
          )
        })}
      </div>
    </section>
  )
}
