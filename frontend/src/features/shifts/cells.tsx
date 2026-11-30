/**
 * Ячейки таблиц смен — общие для экрана 16 «Обзор за день» и экрана 02 «Смены», чтобы смена выглядела
 * одинаково: плашка итога, полоса выпуска к заданию, остановки на проверке. Правило итога — `tone.ts`.
 * Цвета — те же, что на схеме участка (styles/components/shift-cells.css): выполнено — зелёный,
 * не выполнено — янтарный, нет итога — штриховка, смена идёт — тёмно-серый. Неизвестное не рисуется как 0.
 */
import { Link } from 'react-router-dom'
import { int, pct } from '../../shared/format'
import { hasResult, type ShiftTone } from './tone'

const TONE_LABEL: Record<ShiftTone, string> = {
  ok: 'Выполнено',
  below: 'Не выполнено',
  none: 'Нет итога',
  open: 'Идёт',
}

/** Плашка итога смены. */
export function TonePill({ tone }: { tone: ShiftTone }) {
  return <span className={`tone-pill ${tone}`}>{TONE_LABEL[tone]}</span>
}

/**
 * Выпуск к заданию: полоса заполнения до 100% и подпись. У смены без итога полоса заштрихована,
 * а подпись говорит, что учтена только часть, — доля выполнения неизвестна и процент не пишется.
 */
export function OutputBar({
  good,
  target,
  fulfillment,
  tone,
}: {
  good: number | null
  target: number
  fulfillment: number | null
  tone: ShiftTone
}) {
  const known = hasResult(tone)
  const share = good !== null && target > 0 ? Math.min(1, good / target) : 0
  return (
    <div className={`output-bar ${tone}`}>
      <div className="output-bar-text">
        <span>
          <b>{int(good)}</b> <span className="muted">из {int(target)}</span>
        </span>
        <span className={known ? 'output-bar-pct' : 'muted small'}>
          {known ? fulfillmentText(fulfillment, tone) : tone === 'open' ? 'на текущий момент' : 'по учтённой части'}
        </span>
      </div>
      <div className="output-bar-track" aria-hidden="true">
        <span style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  )
}

/**
 * Доля выполнения с одним знаком. У невыполненной смены округляем вниз: 3 649 из 3 650 — это «99,9%»,
 * а не «100,0%» рядом с плашкой «Не выполнено».
 */
function fulfillmentText(fulfillment: number | null, tone: ShiftTone): string {
  if (fulfillment === null || tone !== 'below') return pct(fulfillment, 1)
  return pct(Math.floor(fulfillment * 1000) / 1000, 1)
}

/** Остановки смены: всего и сколько ждут мастера (ссылка в очередь этой смены). */
export function StopsCell({ total, pending, to }: { total?: number; pending: number; to: string }) {
  return (
    <span className="stops-cell">
      {total !== undefined && <span>{total} всего</span>}
      {pending > 0 ? (
        <Link className="pending-pill" to={to} onClick={(e) => e.stopPropagation()}>
          {pending} на проверке
        </Link>
      ) : (
        <span className="muted small">{total === 0 ? 'не было' : 'разобраны'}</span>
      )}
    </span>
  )
}
