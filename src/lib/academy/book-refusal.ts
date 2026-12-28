/**
 * What the server says of a workout that is already in the book (item 159, docs/native-contracts/workouts-library.md). It says it only with
 * `workout_book_no_duplicates` on for whoever saves, so without a code here a screen stays as it was. No text of the server is shown.
 */
export type RefusalCode = 'name_missing' | 'already_in_book' | 'name_taken';
export interface Existing { id: string; name: string }
export interface BookRefusal {
  code: RefusalCode;
  /** The one that is there. null = it is there, and which one it is was not said. */
  existing: Existing | null;
  /** What was sent: under which name, which workout, and whether "save anyway" was already said. */
  sent: { name: string; what: string; anyway: boolean };
}

const CODES: Record<RefusalCode, number> = { name_missing: 400, already_in_book: 409, name_taken: 409 };

function existingOf(v: unknown): Existing | null {
  const e = v as { id?: unknown; name?: unknown } | null | undefined;
  return typeof e?.id === 'string' && typeof e.name === 'string' ? { id: e.id, name: e.name } : null;
}

export function bookRefusal(status: number, body: unknown, sent: BookRefusal['sent']): BookRefusal | null {
  const { code, existing } = (body ?? {}) as { code?: unknown; existing?: unknown };
  if (typeof code !== 'string' || CODES[code as RefusalCode] !== status) return null;
  return { code: code as RefusalCode, existing: existingOf(existing), sent };
}

const plain = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * May "save anyway" be said now? Only of a workout that is there under another name: under its very name it is refused again, and so is
 * a name that is taken. Not after the steps were changed: that workout was not compared yet, and a plain save compares it.
 */
export function anywayNow(r: BookRefusal, now: { name: string; what: string }): 'yes' | 'other-name' | 'no' {
  if (r.code !== 'already_in_book' || now.what !== r.sent.what) return 'no';
  const again = r.sent.anyway && plain(now.name) === plain(r.sent.name);
  return again || (r.existing && plain(r.existing.name) === plain(now.name)) ? 'other-name' : 'yes';
}

/** Saved, but the server could not look whether it is there already. */
export const notCompared = (body: unknown): boolean => (body as { duplicatesChecked?: unknown } | null)?.duplicatesChecked === false;

/** A row of an import that was not brought in, because it is there or its name is. */
export interface NotBrought { key: string; name: string; code: 'already_in_book' | 'name_taken'; existing: Existing | null }

export function notBrought(body: unknown): NotBrought[] {
  const list = (body as { duplicates?: unknown } | null)?.duplicates;
  return (Array.isArray(list) ? list : []).flatMap((d: { key?: unknown; name?: unknown; code?: unknown; existing?: unknown } | null) =>
    (typeof d?.key === 'string' && (d.code === 'already_in_book' || d.code === 'name_taken')
      ? [{ key: d.key, name: typeof d.name === 'string' ? d.name : '', code: d.code, existing: existingOf(d.existing) }] : []));
}
