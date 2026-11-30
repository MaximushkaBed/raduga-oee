/**
 * Чертёж здания участка в SVG: наружные стены, перегородки, двери с дугой открывания, окна, колонны,
 * ворота и проезд погрузчика. Станки — карточки с мини-графиком поверх зала (FloorPlan.tsx), здесь их нет.
 * Только рисунок (`aria-hidden`): данные станков читаются в карточках и таблице.
 * Геометрия — `floorLayout.ts`, цвета — классы из styles/screens/summary.css (токены).
 */
import type { FloorLayout } from './floorLayout'

/** Дверь в перегородке: проём и дуга открывания полотна в сторону помещения. */
function Door({ x, y, w, toLeft }: { x: number; y: number; w: number; toLeft: boolean }) {
  const s = toLeft ? -1 : 1
  return (
    <g className="bp-door">
      <rect className="bp-gap" x={x - 7} y={y} width={14} height={w} />
      <path d={`M ${x} ${y} L ${x + s * w} ${y} A ${w} ${w} 0 0 ${toLeft ? 0 : 1} ${x} ${y + w}`} />
    </g>
  )
}

export function BuildingPlan({ layout: L }: { layout: FloorLayout }) {
  const W = L.width
  const H = L.height
  const { x1, x2 } = L.hall
  const midHall = (x1 + x2) / 2
  // колонны каркаса — по сетке зала, на стенах и посередине высоты
  const colsX = [x1, x1 + (x2 - x1) / 3, x1 + ((x2 - x1) * 2) / 3, x2]
  const colsY = [20, Math.round(H / 2), H - 20]
  const windows = [0, 1, 2].map((i) => {
    const a = x1 + ((x2 - x1) / 3) * i + 50
    return [a, a + (x2 - x1) / 3 - 100] as const
  })
  const gateW = 130
  return (
    <svg className="bp" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false">
      <defs>
        <pattern id="bp-floor" width="40" height="40" patternUnits="userSpaceOnUse">
          <path d="M 40 0 L 0 0 0 40" className="bp-grid" />
        </pattern>
        <pattern id="bp-hatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2="10" className="bp-hatch-line" />
        </pattern>
      </defs>

      {/* пол: зал — сетка плитки, помещения — штриховка */}
      <rect x={10} y={10} width={W - 20} height={H - 20} className="bp-floor" />
      <rect x={x1} y={10} width={x2 - x1} height={H - 20} fill="url(#bp-floor)" />
      <rect x={10} y={10} width={x1 - 10} height={H - 20} fill="url(#bp-hatch)" />
      <rect x={x2} y={10} width={W - 10 - x2} height={H - 20} fill="url(#bp-hatch)" />

      {/* наружные стены и перегородки */}
      <rect x={10} y={10} width={W - 20} height={H - 20} className="bp-wall" />
      <line x1={x1} y1={10} x2={x1} y2={H - 10} className="bp-partition" />
      <line x1={x2} y1={10} x2={x2} y2={H - 10} className="bp-partition" />
      <line x1={10} y1={L.leftSplit} x2={x1} y2={L.leftSplit} className="bp-partition" />
      <line x1={x2} y1={L.rightSplit} x2={W - 10} y2={L.rightSplit} className="bp-partition" />

      {/* окна в наружной стене зала */}
      {windows.map(([a, b]) => (
        <g key={a} className="bp-window">
          <rect className="bp-gap" x={a} y={3} width={b - a} height={14} />
          <line x1={a} y1={6} x2={b} y2={6} />
          <line x1={a} y1={14} x2={b} y2={14} />
        </g>
      ))}

      {colsX.flatMap((cx) =>
        colsY.map((cy) => (
          <rect key={`${cx}-${cy}`} className="bp-column" x={cx - 9} y={cy - 9} width={18} height={18} />
        )),
      )}

      {/* двери из зала в каждое помещение */}
      <Door x={x1} y={Math.round(L.leftSplit / 2) - 28} w={56} toLeft />
      <Door x={x1} y={Math.round((L.leftSplit + H) / 2) - 28} w={56} toLeft />
      <Door x={x2} y={Math.round(L.rightSplit / 2) - 28} w={56} toLeft={false} />
      <Door x={x2} y={Math.round((L.rightSplit + H) / 2) - 28} w={56} toLeft={false} />

      {/* проезд погрузчика и ворота в нижней стене */}
      <rect className="bp-lane" x={x1 + 6} y={L.laneY} width={x2 - x1 - 12} height={56} />
      <line className="bp-lane-mark" x1={x1 + 24} y1={L.laneY + 28} x2={x2 - 24} y2={L.laneY + 28} />
      <text className="bp-small bp-lane-text" x={midHall} y={L.laneY - 8} textAnchor="middle">
        Проезд погрузчика
      </text>
      <rect className="bp-gap" x={midHall - gateW / 2} y={H - 17} width={gateW} height={14} />
      <line className="bp-gate" x1={midHall - gateW / 2} y1={H - 10} x2={midHall + gateW / 2} y2={H - 10} />
      <text className="bp-small" x={midHall} y={H - 22} textAnchor="middle">
        Ворота
      </text>

      {/* помещения и их оснащение */}
      <text className="bp-room-label" x={x1 / 2 + 5} y={56} textAnchor="middle">
        Склад сырья
      </text>
      {[0, 1].map((r) =>
        [0, 1, 2].map((c) => (
          <rect key={`p${r}${c}`} className="bp-stock" x={34 + c * 58} y={86 + r * 62} width={48} height={48} rx={3} />
        )),
      )}
      <text className="bp-room-label" x={x1 / 2 + 5} y={L.leftSplit + 46} textAnchor="middle">
        Сушка сырья
      </text>
      <circle className="bp-stock" cx={80} cy={L.leftSplit + 110} r={30} />
      <circle className="bp-stock" cx={150} cy={L.leftSplit + 110} r={30} />
      <text className="bp-room-label" x={(x2 + W) / 2 - 5} y={56} textAnchor="middle">
        ОТК
      </text>
      <rect className="bp-stock" x={x2 + 30} y={86} width={150} height={60} rx={4} />
      <text className="bp-room-label" x={(x2 + W) / 2 - 5} y={L.rightSplit + 46} textAnchor="middle">
        Склад продукции
      </text>
      {/* стеллажи — сколько помещается до наружной стены */}
      {Array.from({ length: Math.max(1, Math.floor((H - L.rightSplit - 110) / 62)) }, (_, i) => (
        <rect
          key={`r${i}`}
          className="bp-stock"
          x={x2 + 26}
          y={L.rightSplit + 76 + i * 62}
          width={158}
          height={38}
          rx={3}
        />
      ))}
    </svg>
  )
}
