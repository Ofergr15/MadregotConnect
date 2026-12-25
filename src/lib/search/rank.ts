/**
 * A member's name against the typed text, nothing else (Ofer, 24.12: "ofir" must not show "Ofer").
 * 0 = a word of the name starts with it, or every typed word starts some word of the name ("last first")
 * 1 = the name contains it · null = it does not answer.
 * Letter case, accents and niqqud are ignored. No spelling variants, and no Hebrew ↔ Latin.
 *
 * The app has the same rule: ios/Madregot/Features/Search/MemberMatch.swift.
 */
const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f\u0591-\u05bd\u05bf-\u05c7]/g, '').toLowerCase()
  .replace(/[\s\-\u05be]+/g, ' ').trim();

export function nameRank(name: string | null | undefined, query: string): 0 | 1 | null {
  const text = fold(query);
  const own = fold(name || '');
  if (text.length < 2) return null;
  const words = own.split(' ');
  if (` ${own}`.includes(` ${text}`) || text.split(' ').every((t) => words.some((w) => w.startsWith(t)))) return 0;
  return own.includes(text) ? 1 : null;
}

/** The rows whose name answers: starts first, then contains; equals keep the order they came in. */
export function byNameRank<T extends { name?: string | null }>(rows: T[], query: string): T[] {
  const of = (rank: 0 | 1) => rows.filter((r) => nameRank(r.name, query) === rank);
  return [...of(0), ...of(1)];
}
