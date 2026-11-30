/**
 * Схема участка на экране 16: план здания (`BuildingPlan`) и карточка на каждую смену дня в своём пролёте
 * зала. Цвет — состояние станка (`summary/view.ts::machineState`), на карточке — выполнение, OEE,
 * простой, остановки на проверке и одна строка причины; под карточкой — мини-график хода смены
 * (`ShiftStrip`). Карточка ведёт в разбор смены (экран 01).
 *
 * План можно двигать и масштабировать (`usePanZoom`) и открыть во весь экран (`useFullscreen`):
 * на демо и на большом участке так видно и общий вид, и подробности станка.
 *
 * Координат станков и плана цеха в данных нет, поэтому план условный: станки стоят в зале по порядку,
 * по три в ряд, помещения нарисованы для ориентира. Подпись над схемой говорит об этом прямо.
 * На узком экране карточки идут списком под планом — поверх они не читаются.
 */
import { useRef } from 'react'
import { Link } from 'react-router-dom'
import { qs } from '../../shared/api'
import { fulfillmentPercent, minutes, pct } from '../../shared/format'
import { plural } from '../../shared/plural'
import { BuildingPlan } from './BuildingPlan'
import { floorLayout, percent } from './floorLayout'
import { ShiftStrip } from './ShiftStrip'
import type { AttentionItem, SummaryRow } from './types'
import { useFullscreen } from './useFullscreen'
import { MAX_SCALE, MIN_SCALE, usePanZoom } from './usePanZoom'
import { extraAttention, machineState } from './view'

const LEGEND: { tone: string; text: string }[] = [
  { tone: 'ok', text: 'задание выполнено' },
  { tone: 'below', text: 'не выполнил задание' },
  { tone: 'none', text: 'нет итога — данных не хватает' },
  { tone: 'open', text: 'смена идёт' },
]
const STRIP_LEGEND: { state: string; text: string }[] = [
  { state: 'RUN', text: 'работа' },
  { state: 'STOP', text: 'остановка' },
  { state: 'BREAK', text: 'перерыв' },
  { state: 'NO_SIGNAL', text: 'нет связи' },
]

export function FloorPlan({
  area,
  rows,
  attention,
  shiftUrl,
  source,
}: {
  area: string
  rows: SummaryRow[]
  attention: AttentionItem[]
  shiftUrl: (shiftId: string) => string
  source: string
}) {
  const layout = floorLayout(rows.length)
  // ширина карточки — доля пролёта, чтобы три карточки ряда не налезали друг на друга
  const cardWidth = percent(layout.bayWidth - 24, layout.width)
  const extra = extraAttention(attention)
  const box = useRef<HTMLDivElement>(null)
  const full = useFullscreen(box)
  const pz = usePanZoom()
  const { scale, x, y } = pz.view

  return (
    <section className="floor-section" aria-labelledby="summary-plan">
      <div className="panel-head">
        <h2 id="summary-plan">Схема участка «{area}»</h2>
        <span className="muted small">Условный план: станки расставлены по порядку, а не по чертежу цеха</span>
      </div>
      <div className={`floor-box${full.active ? ' is-full' : ''}`} ref={box}>
        <div className="floor-tools" role="toolbar" aria-label="Схема участка">
          <span className="muted small floor-hint">Потяните план мышью · Ctrl + колесо — масштаб</span>
          <button type="button" className="btn btn-ghost" onClick={pz.zoomOut} disabled={scale <= MIN_SCALE}>
            <span aria-hidden="true">−</span>
            <span className="sr-only">Отдалить</span>
          </button>
          <span className="floor-scale" aria-live="polite">
            {Math.round(scale * 100)}%
          </span>
          <button type="button" className="btn btn-ghost" onClick={pz.zoomIn} disabled={scale >= MAX_SCALE}>
            <span aria-hidden="true">+</span>
            <span className="sr-only">Приблизить</span>
          </button>
          <button type="button" className="btn btn-ghost" onClick={pz.reset} disabled={scale === 1}>
            Весь план
          </button>
          {full.supported && (
            <button type="button" className="btn btn-ghost" onClick={full.toggle}>
              {full.active ? 'Выйти из полноэкранного режима' : 'Во весь экран'}
            </button>
          )}
        </div>
        <div className={`floor-viewport${scale > 1 ? ' is-zoomed' : ''}`} ref={pz.frame} {...pz.handlers}>
          <div className="floor" style={{ transform: `translate(${x}px, ${y}px) scale(${scale})` }}>
            <BuildingPlan layout={layout} />
            <ul className="floor-cards" aria-label="Станки участка">
              {rows.map((r, i) => (
                <li
                  key={r.shift_id}
                  style={{
                    left: percent(layout.bays[i].x, layout.width),
                    top: percent(layout.bays[i].cardTop, layout.height),
                    width: cardWidth,
                  }}
                >
                  <MachineCard row={r} to={shiftUrl(r.shift_id)} />
                  <ShiftStrip row={r} />
                  <Link className="floor-history" to={`/machines/${encodeURIComponent(r.machine)}${qs({ source })}`}>
                    История {r.machine} →
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
      <ul className="floor-legend" aria-label="Цвета схемы">
        {LEGEND.map((l) => (
          <li key={l.tone}>
            <span className={`floor-swatch ${l.tone}`} aria-hidden="true" /> {l.text}
          </li>
        ))}
        {STRIP_LEGEND.map((l) => (
          <li key={l.state}>
            <span className={`floor-swatch seg seg-${l.state}`} aria-hidden="true" /> {l.text}
          </li>
        ))}
      </ul>
      {extra.length > 0 && (
        <ul className="floor-extra">
          {extra.map((a) => (
            <li key={a.shift_id + a.kind}>
              <b>{a.title}</b> — {a.text}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function MachineCard({ row: r, to }: { row: SummaryRow; to: string }) {
  const state = machineState(r)
  // у смены без итога выполнение и OEE неизвестны — пишем словами, а не «0%» или «—»
  const unknown = state.tone === 'none' || state.tone === 'open'
  return (
    <Link className={`floor-machine ${state.tone}`} to={to} draggable={false}>
      <span className="floor-head">
        <b>{r.machine}</b>
        <span className="floor-status">{state.status}</span>
      </span>
      <span className="muted small">
        {r.product} · смена {r.shift}
      </span>
      <dl className="floor-metrics">
        <div>
          <dt>Выполнение</dt>
          <dd>{unknown ? 'нет итога' : fulfillmentPercent(r.fulfillment)}</dd>
        </div>
        <div>
          <dt>OEE</dt>
          <dd>{unknown ? 'нет итога' : pct(r.oee, 1)}</dd>
        </div>
        <div>
          <dt>Простой</dt>
          <dd>{minutes(r.stop_seconds)}</dd>
        </div>
        <div>
          <dt>На проверке</dt>
          <dd>
            {r.pending_events} {plural(r.pending_events, 'остановка', 'остановки', 'остановок')}
          </dd>
        </div>
      </dl>
      <span className="floor-reason">{state.reason}</span>
    </Link>
  )
}
