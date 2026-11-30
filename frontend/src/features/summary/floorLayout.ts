/**
 * Геометрия условного плана участка (единицы viewBox SVG). Цех — прямоугольное здание: слева склад и
 * подготовка сырья, справа ОТК и склад готовой продукции, между ними производственный зал. Станки
 * встают в зал по порядку, не больше трёх в ряд; рядов столько, сколько нужно, и здание растёт вниз.
 * Это раскладка для наглядности, а не координаты цеха: позиций станков в данных нет.
 */

/** Ширина здания и боковых помещений; высота считается от числа рядов. */
export const WIDTH = 1200
const ROOM_W = 210
const WALL = 10
/** Станков в одном ряду: шире карточка не читается. */
export const PER_ROW = 3
/** Высота ряда: карточка станка с мини-графиком хода смены под ней и проход до следующего ряда. */
const ROW_H = 400
const FIRST_ROW = 44
const LANE_H = 56

export interface BaySpot {
  /** центр пролёта и верх карточки станка */
  x: number
  cardTop: number
}

export interface FloorLayout {
  width: number
  height: number
  hall: { x1: number; x2: number }
  /** перегородки боковых помещений по высоте */
  leftSplit: number
  rightSplit: number
  laneY: number
  bays: BaySpot[]
  /** ширина пролёта — от неё ширина карточки */
  bayWidth: number
}

/** Раскладка для n станков: ряды по PER_ROW, неполный последний ряд — по центру зала. */
export function floorLayout(n: number): FloorLayout {
  const hall = { x1: WALL + ROOM_W, x2: WIDTH - WALL - ROOM_W }
  const rows = Math.max(1, Math.ceil(n / PER_ROW))
  const bayWidth = (hall.x2 - hall.x1) / PER_ROW
  const bays: BaySpot[] = []
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / PER_ROW)
    const inRow = Math.min(PER_ROW, n - row * PER_ROW)
    const col = i % PER_ROW
    const rowStart = (hall.x1 + hall.x2) / 2 - (inRow * bayWidth) / 2
    const cardTop = FIRST_ROW + row * ROW_H
    bays.push({ x: rowStart + bayWidth * (col + 0.5), cardTop })
  }
  const laneY = FIRST_ROW + rows * ROW_H + 10
  const height = laneY + LANE_H + 60
  return {
    width: WIDTH,
    height,
    hall,
    leftSplit: Math.round(height * 0.55),
    rightSplit: Math.round(height * 0.45),
    laneY,
    bays,
    bayWidth,
  }
}

/** Положение в процентах от плана — для карточки поверх SVG. */
export const percent = (v: number, of: number) => `${(v / of) * 100}%`
