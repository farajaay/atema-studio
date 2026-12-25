// ATEMA STUDIO — Arabic session length with the correct counted noun.
//
// «1 ساعات» is wrong Arabic: one and two take their own forms, 3–10 take the
// plural, everything else the singular. Dependency-free and shared by the site
// and both contract mirrors so a card and a contract can't word it differently.

/** 1 → "ساعة واحدة", 2 → "ساعتان", 4 → "4 ساعات", 12 → "12 ساعة".
 *  `digits` lets the contract keep its Eastern numerals (٤ ساعات). */
export function hoursAr(n: number, digits: (n: number) => string = String): string {
  if (n === 1) return 'ساعة واحدة';
  if (n === 2) return 'ساعتان';
  const plural = n === 0 || (Number.isInteger(n) && n >= 3 && n <= 10);
  return `${digits(n)} ${plural ? 'ساعات' : 'ساعة'}`;
}
