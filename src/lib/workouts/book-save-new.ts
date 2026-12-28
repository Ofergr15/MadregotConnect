/** Item 159: a workout into the club's shelf, new or edited, compared with it first (./book-duplicates). /api/workouts/library with the switch on. */
import type { ParsedWorkout } from '@/lib/ai/types';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { changeGuarded, saveGuarded, type BookEntry, type BookSeen, type Existing } from './book-duplicates';
import { libraryItem, withoutTwins, WORKOUT_LIBRARY_TABLE, type LibraryItem, type LibraryRow } from './library';
import { isReplacedBy, keysOfWorkout, libraryRows, wholeBook } from './library-history';
import { handRow, twin, updateInBook, type BookTwin, type BookUpdate, type HandSave } from './library-save';

type Db = ReturnType<typeof createServerClient>;
type Row = Record<string, unknown>;

export type NewSave =
  | { outcome: 'saved'; item: BookTwin; checked: boolean }
  | { outcome: 'already_in_book' | 'name_taken'; existing: Existing }
  /** The new version of a week's workout is the workout as it is. */
  | { outcome: 'already' }
  | { outcome: 'not_ready' };

/** `history` = this person's book has the published weeks in it (`workout_book_history`). */
async function clubShelf(db: Db, history: boolean, isReplaced: (i: LibraryItem) => boolean, replaces: { key: string; group: number | null } | null): Promise<BookSeen> {
  const entries = (items: LibraryItem[], sameWorkout: (i: LibraryItem) => boolean = () => false): BookEntry[] =>
    items.filter((i) => !isReplaced(i)).map((i) => ({ id: i.id, name: i.name, group: i.group, steps: i.workout.steps, ...(sameWorkout(i) ? { sameWorkout: true } : {}) }));
  if (history) {
    const book = await wholeBook(db, () => false);
    // One pack's new version: the other packs' rows of that workout keep its name, as the week wrote them or in a new version of their own.
    const old = replaces && book.items.find((i) => keysOfWorkout(i).includes(replaces.key));
    const keys = new Set(old ? keysOfWorkout(old) : []);
    const sameWorkout = (i: LibraryItem) => !!replaces && replaces.group !== null && i.group !== null && i.group !== replaces.group
      && (keysOfWorkout(i).includes(replaces.key) || keys.has(book.versionOf.get(i.id) ?? ''));
    return { entries: entries(book.items, sameWorkout), complete: !book.more && book.history === 'ready' };
  }
  const library = await libraryRows(db);
  return { entries: entries(withoutTwins(library?.rows ?? []).map(libraryItem)), complete: !library?.more };
}

/** The very same content under the very same name (the table's key), in a row the list leaves out or that could not be read before. */
async function refusedByTable(db: Db, row: LibraryRow, isReplaced: (i: LibraryItem) => boolean): Promise<{ outcome: 'already' } | { outcome: 'already_in_book'; existing: Existing }> {
  const { data, error } = await db.from(WORKOUT_LIBRARY_TABLE).select('id, name, workout_type, group_number, workout').eq('fingerprint', row.fingerprint).maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('the library refused a row it does not have');
  const there = libraryItem(data as unknown as Row);
  return isReplaced(there) ? { outcome: 'already' } : { outcome: 'already_in_book', existing: { id: there.id, name: there.name } };
}

/** A database error of the save itself, other than a missing table, throws. */
export async function saveNewToBook(
  db: Db, workout: ParsedWorkout, { group = null, by = null, replaces = null }: HandSave, { saveAnyway, history }: { saveAnyway: boolean; history: boolean },
): Promise<NewSave> {
  const row = handRow(workout, group);
  if (by) row.workout = { ...row.workout, savedBy: by, ...(replaces ? { replaces } : {}) }; // after the fingerprint: who saved it is not the workout
  const isReplaced = (i: LibraryItem) => replaces !== null && isReplacedBy(i, replaces.key);

  const done = await saveGuarded<Row>({ name: row.name, group, steps: row.workout.steps }, {
    shelf: 'club',
    saveAnyway,
    read: () => clubShelf(db, history, isReplaced, replaces && { key: replaces.key, group }),
    insert: async (id) => await db.from(WORKOUT_LIBRARY_TABLE).insert({ ...row, ...(id ? { id } : {}) } as never)
      .select('id, name, workout_type, distance_km').single() as { data: Row | null; error: unknown },
  });
  switch (done.outcome) {
    case 'saved': return { outcome: 'saved', item: twin(done.row), checked: done.checked };
    case 'already_in_book':
    case 'name_taken': return done;
    case 'conflict': return refusedByTable(db, row, isReplaced);
    case 'error':
      if (isMissingTable(done.error as never)) return { outcome: 'not_ready' };
      throw done.error ?? new Error('the library gave no row back');
  }
}

export type Change = Exclude<BookUpdate, { outcome: 'saved' }>
  /** `checked` null = the name and the steps are as they were, so nothing was compared. */
  | { outcome: 'saved'; item: BookTwin; checked: boolean | null }
  | { outcome: 'already_in_book' | 'name_taken'; existing: Existing };

/** A new version over a workout that was saved by hand (./library-save `updateInBook`: who may, and over which version), compared first. */
export async function changeInBook(
  db: Db, id: string, version: string, workout: ParsedWorkout, who: { by: string | null; mayAll: boolean }, { saveAnyway }: { saveAnyway: boolean },
): Promise<Change> {
  const done = await updateInBook<Change>(db, id, version, workout, { ...who, sameNameOk: true }, async ({ held, row, replaces, write }) => {
    const group = row.group_number;
    // As for a new version of the week's workout: the one it replaces, and the other packs' rows of it, do not take its name.
    const isReplaced = (i: LibraryItem) => replaces !== null && isReplacedBy(i, replaces.key);
    const made = await changeGuarded<Row>(
      { id, name: String(held.name ?? ''), group, steps: (held.workout as Row | null)?.steps },
      { name: row.name, steps: row.workout.steps },
      { saveAnyway, read: () => clubShelf(db, true, isReplaced, replaces && { key: replaces.key, group }), write },
    );
    switch (made.outcome) {
      case 'saved': return made.row ? { outcome: 'saved', item: twin(made.row), checked: made.checked } : { outcome: 'changed' };
      case 'conflict': return refusedByTable(db, row, isReplaced);
      case 'error': throw made.error;
      default: return made;
    }
  });
  return done.outcome === 'saved' && !('checked' in done) ? { ...done, checked: null } : done as Change;
}
