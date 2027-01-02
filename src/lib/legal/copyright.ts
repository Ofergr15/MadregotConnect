/** The year the first code was written (first commit: 2026-06-27). */
const FIRST_YEAR = 2026;

/**
 * "2026–2027": the first year to the current one, for the copyright line. The range sits in a
 * left-to-right isolate (U+2066 … U+2069), or a Hebrew line draws it as "2027–2026".
 */
export function copyrightYears(now: Date = new Date()): string {
  const year = now.getFullYear();
  return year > FIRST_YEAR ? `\u2066${FIRST_YEAR}–${year}\u2069` : String(FIRST_YEAR);
}
