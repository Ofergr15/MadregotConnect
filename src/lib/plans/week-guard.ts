import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { changedDays, weekVersionOf } from '@/lib/plan-builder/week-version';
import { withSendLock } from '@/lib/watch/send-lock';

/**
 * A trainee's week is one blob, so a save of the whole week also writes the days its screen never saw change.
 * A screen that sends back the `weekVersion` it was given is stopped when somebody else changed a day since
 * (lib/plan-builder/week-version.ts). The check and the write are one step here: both under one lease per runner
 * and week, which every writer of a trainee's row takes for its own write. The lease table is the watch sends'
 * (migration 355), under a name of its own, so a send that is running holds nothing up.
 */

type Db = ReturnType<typeof createServerClient>;

const ALL = new Set([0, 1, 2, 3, 4, 5, 6]);
const DAY_WORDS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];
const lease = <T>(db: Db, athleteId: string, week: string, job: () => Promise<T>, waitMs: number) =>
  withSendLock(db, athleteId, [`week-${week}`], job, { waitMs, stepMs: 200 });

/** Holds the week of every one of these runners around `job`, or, when one is still being saved, none and `busy`. */
export async function holdWeeks<T>(db: Db, athleteIds: string[], week: string, job: () => Promise<T>): Promise<{ busy: true } | { busy: false; value: T }> {
  // In one order for everybody: two saves of the same people meet on the first of them.
  const [first, ...rest] = [...new Set(athleteIds)].sort();
  if (!first) return { busy: false, value: await job() };
  const out = await lease(db, first, week, () => holdWeeks(db, rest, week, job), 5000);
  return out.busy ? out : out.value;
}

/** One write of a trainee's row by a door that checks nothing: it waits for a save that is checking, and always goes. */
export async function inWeekTurn<T>(db: Db, athleteId: string, week: string, write: () => Promise<T>): Promise<T> {
  const out = await lease(db, athleteId, week, write, 15_000);
  return out.busy ? write() : out.value;
}

/** The workouts of a trainee's stored week. */
export const workoutsOf = (stored: unknown): ParsedWorkout[] => {
  const all = (stored as { workouts?: unknown } | null | undefined)?.workouts;
  return Array.isArray(all) ? all as ParsedWorkout[] : [];
};
/** What GET gives with a trainee's stored week. No week = ''. */
export const storedWeekVersion = (stored: unknown): string => weekVersionOf(workoutsOf(stored));

export interface ChangedWeek { athleteId: string; days: number[]; weekVersion: string }

/** What somebody else changed since `seen`, or null. `weekVersion` is the week now: a save that says it was told goes through. */
export function changedSince(athleteId: string, seen: string, now: unknown, writing: unknown): ChangedWeek | null {
  const days = changedDays(seen, workoutsOf(now), workoutsOf(writing), ALL);
  return days.length ? { athleteId, days, weekVersion: storedWeekVersion(now) } : null;
}

/** The lease name the club's own week is saved under, in place of a runner's id. */
export const CLUB = 'club';
/** The club's week is a list per pack; one stored as a single list is the same list for all three. */
export const packsOf = (stored: unknown): ParsedWorkout[][] =>
  (['group1', 'group2', 'group3'] as const).map((g) => workoutsOf((stored as Record<string, unknown> | null | undefined)?.[g] ?? stored));
/** What GET gives with the club's week: a version per pack. */
export const clubWeekVersion = (stored: unknown): string => packsOf(stored).map(weekVersionOf).join('/');

/** The days of the club's week that somebody else changed since `seen`, in any pack. None = the save may go. */
export function clubDaysChanged(seen: string, now: unknown, writing: unknown): number[] {
  const was = seen.split('/'), is = packsOf(now), mine = packsOf(writing);
  return [...new Set(is.flatMap((pack, i) => changedDays(was[i] ?? '', pack, mine[i], ALL)))].sort();
}

/** `weekChangedBody` for the club's week: the same words, with nobody's name. */
export const clubChangedBody = (days: number[], now: unknown) => ({ ...changedWords(dayWords(days), 'save'), days, weekVersion: clubWeekVersion(now) });

const dayWords = (days: number[]) => `${days.length === 1 ? 'יום' : 'ימים'} ${days.map((d) => DAY_WORDS[d]).join(', ')}`;
const changedWords = (who: string, did: 'save' | 'publish') => ({
  error: `השבוע השתנה בינתיים ממקום אחר (${who}). ${did === 'publish' ? 'שום דבר לא פורסם. פרסום נוסף יחליף' : 'שום דבר לא נשמר. שמירה נוספת תחליף'} את מה שהשתנה.`,
  code: 'week_changed' as const,
});

/** The 409 of a save (or a publish) that was stopped: who and which days (0 = Sunday). Nothing was saved for anybody. */
export async function weekChangedBody(db: Db, stopped: ChangedWeek[], did: 'save' | 'publish' = 'save') {
  // For the sentence only: not read = the days without the names.
  const { data } = await db.from('athletes').select('id, name').in('id', stopped.map((c) => c.athleteId));
  const names = new Map(((data ?? []) as Array<{ id: string; name: string | null }>).map((a) => [a.id, a.name]));
  const changed = stopped.map((c) => ({ ...c, name: names.get(c.athleteId) ?? undefined }));
  const who = changed.map((c) => `${c.name ? `${c.name}: ` : ''}${dayWords(c.days)}`).join('; ');
  return {
    ...changedWords(who, did), trainees: changed,
    ...(changed.length === 1 ? { days: changed[0].days, weekVersion: changed[0].weekVersion } : {}),
  };
}
/** The 409 when somebody is saving one of these weeks at this very moment. */
export const WEEK_BUSY = { error: 'השבוע הזה נשמר עכשיו ממקום אחר. שום דבר לא נשמר, אפשר לנסות שוב.', code: 'week_busy' } as const;

/** A publish that was stopped: a day of the draft was changed by somebody else too. It is a draft again. */
export class WeekChanged extends Error {
  code = 'week_changed' as const;
  constructor(readonly week: ChangedWeek, /** The draft's `source.seen` once its coach was told. */ readonly told: string) { super('week_changed'); }
}
/** A publish that was stopped while somebody is saving the same week. The draft is as it was. */
export class WeekBusy extends Error { code = 'week_busy' as const; }
