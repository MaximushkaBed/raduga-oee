/** Русское склонение существительного по числу для подписей экрана 16. */

/** 1 станок, 2 станка, 5 станков (11–14 — всегда «много»). */
export const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10
  const m100 = n % 100
  if (m10 === 1 && m100 !== 11) return one
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few
  return many
}
