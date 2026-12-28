import type { createServerClient } from '@/lib/supabase/server';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { planWeekStartOf } from '@/lib/utils';

/**
 * "Week X of the preparation" (153b). The club sets when the preparation starts and, if it likes, the day of the race. With no
 * start date nothing is said anywhere. A week runs Sunday to Saturday, and the one the start date is in is week 1. The week
 * of the race is the last one with a number.
 *
 * Kept in `app_settings`, a row of its own beside the club's other settings: no migration.
 *
 * Switch `native_prep_week_dates`, the club's row alone. Off or not read = the dates are not given, not saved and not said anywhere,
 * also when they are stored; a number that a coach typed at the publish is not of this switch.
 */
type Db = ReturnType<typeof createServerClient>;

export const prepDatesOn = (db: Db): Promise<boolean> => clubSwitchOn('native_prep_week_dates', db);

export const PREP_KEY = 'club_preparation';
export interface Prep { startDate: string | null; raceDate: string | null }
const NONE: Prep = { startDate: null, raceDate: null };
/** A start date nobody changed after the race: no preparation is longer. The same limit as for a number a coach types. */
export const PREP_WEEKS_MAX = 60;

/** A real day of the calendar, or null. */
const day = (v: unknown): string | null => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const at = new Date(`${v}T12:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === v ? v : null;
};

/** `week`: its Sunday. Null = nothing is said of the preparation. */
export function prepWeekOf(prep: Prep, week: string): number | null {
  if (!prep.startDate) return null;
  const sunday = week.slice(0, 10), first = planWeekStartOf(prep.startDate);
  if (sunday < first || (prep.raceDate && sunday > prep.raceDate)) return null;
  const n = Math.round((Date.parse(`${sunday}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / (7 * 86_400_000)) + 1;
  return n <= PREP_WEEKS_MAX ? n : null;
}

export function parsePrep(value: unknown): Prep {
  try {
    const p = (typeof value === 'string' ? JSON.parse(value) : value) as Partial<Prep> | null;
    return { startDate: day(p?.startDate), raceDate: day(p?.raceDate) };
  } catch { return NONE; }
}

/** What a coach typed; '' and null empty a field. The name of the field that is wrong, when one is. */
export function validPrep(v: unknown): { ok: true; prep: Prep } | { ok: false; field: 'startDate' | 'raceDate' } {
  const p = (v ?? {}) as Record<string, unknown>;
  const prep: Prep = { ...NONE };
  for (const field of ['startDate', 'raceDate'] as const) {
    if (p[field] === undefined || p[field] === null || p[field] === '') continue;
    prep[field] = day(p[field]);
    if (!prep[field]) return { ok: false, field };
  }
  // A race with no start says nothing by itself, and is kept for when the start is known.
  if (prep.startDate && prep.raceDate && prep.raceDate < prep.startDate) return { ok: false, field: 'raceDate' };
  return { ok: true, prep };
}

/** Throws when it was not read. */
export async function readPrep(db: Db): Promise<Prep> {
  const { data, error } = await db.from('app_settings').select('value').eq('key', PREP_KEY).maybeSingle();
  if (error) throw error;
  return parsePrep((data as { value: string | null } | null)?.value ?? null);
}

export async function writePrep(db: Db, prep: Prep): Promise<void> {
  const { error } = await db.from('app_settings').upsert({ key: PREP_KEY, value: JSON.stringify(prep), updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw error;
}

/** For a message or a page about this week. Switch off, or not read = nothing is said: neither waits for it. */
export async function prepWeekFor(db: Db, week: string): Promise<number | null> {
  try { return (await prepDatesOn(db)) ? prepWeekOf(await readPrep(db), week) : null; }
  catch (e) { console.error('[plan-builder] the preparation was not read', (e as { code?: string })?.code ?? (e as Error)?.name); return null; }
}
