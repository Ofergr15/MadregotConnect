import type { createServerClient } from '@/lib/supabase/server';
import { storedRow } from '@/lib/access/stored-json';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { ageOn } from '@/lib/join-flow/joiner';
import { israelToday } from '@/lib/utils';
import { checkWords, isDefault, type QuestionWords } from './question-text';

type Db = ReturnType<typeof createServerClient>;

/** One row of `app_settings`, no migration. `all` = every pack; one pack's own words can stand beside it later. */
export const QUESTION_KEY = 'feedback_question';
interface Stored { v: 1; /** null = back to the default. */ all: unknown; by: string | null; at: string }
const isStored = (v: unknown): v is Stored => !!v && typeof v === 'object' && (v as Stored).v === 1 && 'all' in v;

export interface QuestionNow {
  /** null = nobody changed them: the words built into the app and here. */
  words: QuestionWords | null;
  /** What a save has to send back; '' = nothing was ever saved. */
  version: string;
  by: string | null;
  at: string | null;
}

/** Throws when it was not read. A stored text that would be refused today counts as the default. */
export async function readQuestion(db: Db): Promise<QuestionNow> {
  const row = await storedRow(db, QUESTION_KEY, isStored);
  if (!row) return { words: null, version: '', by: null, at: null };
  const checked = row.value?.all ? checkWords(row.value.all) : null;
  return { words: checked?.ok ? checked.words : null, version: row.updatedAt ?? '', by: row.value?.by ?? null, at: row.value?.at ?? null };
}

/**
 * 21 or more by the birth date, and not marked youth. The mark alone does not say it: it is false for everybody who was never
 * asked. No date, no row or a failed read = not known.
 */
async function isKnownAdult(db: Db, athleteId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from('athletes').select('is_youth, birth_date').eq('id', athleteId).maybeSingle();
    const row = data as { is_youth?: boolean | null; birth_date?: string | null } | null;
    if (error || row?.is_youth !== false || !row.birth_date) return false;
    const age = ageOn(row.birth_date.slice(0, 10), israelToday());
    return age >= 21 && age <= 100; // over 100 = a mistyped year, such as 1026
  } catch { return false; }
}

/**
 * The words this runner is asked with: null = ours. Under-21 always get ours, never the club coach's; so does whoever is not
 * known to be older.
 */
export async function wordsFor(db: Db, athleteId: string | null, now: QuestionNow): Promise<QuestionWords | null> {
  return now.words && athleteId && (await isKnownAdult(db, athleteId)) ? now.words : null;
}

/** The coach's question for a push to this runner; null = ours, also when it could not be read: the push goes out either way. */
export async function customQuestion(db: Db, athleteId: string): Promise<string | null> {
  try { return (await wordsFor(db, athleteId, await readQuestion(db)))?.question ?? null; } catch (err) { noteSwallowed('feedback.question', err); return null; }
}

/** Written only over the version its editor saw. false = somebody saved since. `words` null = back to the default. */
export async function saveQuestion(db: Db, o: { words: QuestionWords | null; seen: string; by: string | null; now?: Date }): Promise<boolean> {
  const now = o.now ?? new Date();
  const at = now.toISOString();
  const value = JSON.stringify({ v: 1, all: o.words && !isDefault(o.words) ? o.words : null, by: o.by, at } satisfies Stored);
  if (!o.seen) {
    const { error } = await db.from('app_settings').insert({ key: QUESTION_KEY, value, updated_at: at });
    if (error && error.code !== '23505') throw error;
    return !error;
  }
  // Later than the one it replaces, whatever this server's clock says: the date is the version.
  const updated_at = new Date(Math.max(now.getTime(), Date.parse(o.seen) + 1)).toISOString();
  const { data, error } = await db.from('app_settings').update({ value, updated_at }).eq('key', QUESTION_KEY).eq('updated_at', o.seen).select('key');
  if (error) throw error;
  return !!data?.length;
}
