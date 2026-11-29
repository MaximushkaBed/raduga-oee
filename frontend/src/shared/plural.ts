/**
 * Русское склонение слова по числу — одно правило на все экраны:
 * 1, 21, 101 — «one»; 2–4, 22–24 — «few»; 0, 5–20, 25–30, 111–114 — «many».
 */

/** Форма слова после числа: `plural(n, 'станок', 'станка', 'станков')`. */
export function plural(n: number, one: string, few: string, many: string): string {
  // подписи берут модуль числа: «−12 годных изделий» склоняется как «12»
  const abs = Math.abs(Math.trunc(n))
  const d10 = abs % 10
  const d100 = abs % 100
  if (d10 === 1 && d100 !== 11) return one
  if (d10 >= 2 && d10 <= 4 && (d100 < 12 || d100 > 14)) return few
  return many
}
