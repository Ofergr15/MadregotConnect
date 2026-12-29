import { dropPlanCopies } from '@/lib/plans/drop-copies';
import { isDeepStrictEqual } from 'node:util';
import { COACH_ID } from '@/lib/constants';
import { clubRowsOf } from '@/lib/plans/by-hand';
import { publishedOf } from '@/lib/plans/published-week';
import { isManualPlan } from '@/lib/plans/scope-server';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { createServerClient } from '@/lib/supabase/server';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { EASY_TURN, withSendLock } from '@/lib/watch/send-lock';

// A race (or any one-off) workout written for ONE runner: the TypeScript twin of the SQL
// function add_personal_workout (migration 176), so staff can do from a screen what was
// done for NYC (11-01) and Valencia (12-06) by pasting SQL and a console fetch.
//
// The rule is the SQL's, unchanged: take the club's week for that Sunday, swap the given
// days into `workouts` and every pace group, flag the blob `manual: true` (which makes
// /api/my-watch send it instead of the club week — lib/watch/own-week.ts). Nobody else's
// rows are read for writing.
//
// The club's week is only ever its PUBLISHED one: over a draft the row holds the runner's own days alone, and the club's
// join them for the readers once it is published (lib/plans/by-hand.ts). The SQL still takes a draft as it is.
//
// Another thing is not the SQL's: a second workout in the same week. The SQL takes all of the runner's days in one call and
// replaces the row; the screen sends one day at a time, so replacing the row deleted the day written before, and the
// record of what was sent to the watch with it. Here the days already written stay (another workout for the SAME day
// replaces it), and the row is updated in place.

const GROUP_KEYS = ['group1', 'group2', 'group3'] as const;

/** The Sunday that starts the week holding `date` (YYYY-MM-DD; weeks start on Sunday). */
export function weekStartOf(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}

type Blob = Record<string, unknown> & { workouts?: ParsedWorkout[] };

/** Pure: the club's week with `workouts`' days replaced, in every variant it carries. */
export function mergePersonalDays(club: unknown, workouts: ParsedWorkout[]): Blob {
  const days = new Set(workouts.map((w) => w.dayOfWeek));
  const swap = (list: unknown): ParsedWorkout[] =>
    [...(Array.isArray(list) ? (list as ParsedWorkout[]) : []).filter((w) => !days.has(w.dayOfWeek)), ...workouts];
  const base: Blob = club && typeof club === 'object' ? structuredClone(club as Blob) : { workouts: [] };
  if (Array.isArray(base.workouts)) base.workouts = swap(base.workouts);
  for (const key of GROUP_KEYS) {
    const g = base[key] as { workouts?: unknown } | undefined;
    if (g && typeof g === 'object' && Array.isArray(g.workouts)) base[key] = { ...g, workouts: swap(g.workouts) };
  }
  return { ...base, manual: true };
}

/**
 * The dates written for this runner in a week made by hand; the other days are the club's. A week
 * written before 2026-12-24, or by the SQL function, does not say which: none.
 */
export function personalDates(plan: { parsed_workouts?: unknown }, weekStart: string): string[] {
  const days = isManualPlan(plan) ? (plan.parsed_workouts as { personalDays?: unknown }).personalDays : null;
  return Array.isArray(days) ? days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6).map((d) => planDayKey(weekStart, d)) : [];
}

type Db = ReturnType<typeof createServerClient>;

/** The week holds something written by hand and does not say which day: adding to it could delete that. Nothing was written. */
export class PersonalWeekUnclear extends Error {
  constructor() { super('This runner already has a week written by hand, and it does not say which of its days are theirs. Nothing was changed.'); this.name = 'PersonalWeekUnclear'; }
}

/** Written on this screen: its key says so. */
const hasOwnKey = (w: ParsedWorkout) => !!w.workoutKey?.startsWith('personal-');

/** One day of a stored week, from whichever variant it carries. */
function dayOf(blob: unknown, day: number): ParsedWorkout[] {
  const b = (blob ?? {}) as Record<string, unknown>;
  for (const list of [b.workouts, ...GROUP_KEYS.map((k) => (b[k] as { workouts?: unknown } | undefined)?.workouts)]) {
    const found = (Array.isArray(list) ? (list as ParsedWorkout[]) : []).filter((w) => w.dayOfWeek === day);
    if (found.length) return found;
  }
  return [];
}

const validDays = (named: unknown): number[] => (Array.isArray(named) ? named.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6) : []);

/**
 * A week made by hand, as its runner may have it: their own days and the club's PUBLISHED ones. `club` null = not read:
 * their own days alone. A week that does not name its days: over a published week, and with no club week at all, it
 * stays as it is stored; otherwise a day is theirs when it has this screen's own key, or differs from that day in every
 * stored club row (the SQL gives no key). A day of a draft that was changed since looks like that too, and stays.
 * Null = no day in it is surely theirs: not known, which is not an empty week.
 */
export function weekByHand(stored: unknown, club: { rows: unknown[]; published: unknown } | null): Blob | null {
  const blob = (stored ?? {}) as Blob;
  const named = validDays(blob.personalDays);
  if (!named.length && club && (club.published || !club.rows.length)) return blob;
  const theirs = (d: number) => {
    const there = dayOf(blob, d);
    return there.some(hasOwnKey) || (!!club && !!there.length && !club.rows.some((row) => isDeepStrictEqual(there, dayOf(row, d))));
  };
  const own = (named.length ? named : [0, 1, 2, 3, 4, 5, 6].filter(theirs)).flatMap((d) => dayOf(blob, d));
  if (!own.length && !club?.published) return null;
  // Days that were only worked out are not named: a race of its own on the watch is only a day that was.
  return { ...mergePersonalDays(club?.published, own), ...(named.length ? { personalDays: named } : {}), ...(blob.inOwnWeek === true ? { inOwnWeek: true } : {}) };
}

/**
 * The race (or other one-off workout) that staff wrote for a runner on one day, from their rows written by hand of that
 * week, newest first. `club` = the club's week as stored. A row that does not name its days: a workout with this screen's
 * own key is theirs, one that is the club's is not, and any other could be either. That is `raceUnknown`, never "no race".
 */
export function raceOn(rows: Array<{ parsed_workouts?: unknown }>, day: number, club: unknown): { race: { name: string } | null; raceUnknown?: true } {
  let unknown = false;
  for (const { parsed_workouts: blob } of rows) {
    const named = validDays((blob as Blob | null)?.personalDays);
    const there = dayOf(blob, day);
    const first = there.find((w) => w.steps?.length);
    if (!first || (named.length && !named.includes(day))) continue;
    if (named.length || there.some(hasOwnKey)) return { race: { name: first.name || '' } };
    if (!isDeepStrictEqual(there, dayOf(club, day))) unknown = true;
  }
  return { race: null, ...(unknown ? { raceUnknown: true as const } : {}) };
}

/**
 * The runner's own days in a week made by hand, but for `except`. A week that does not name them (written before
 * 2026-12-24, or by the SQL): a day that is the club's as it is now (`clubs`: published or a draft) is not theirs, one with this screen's own key is;
 * any other day could be either, so it throws.
 */
function ownDays(stored: Blob, clubs: unknown[], except: number): number[] {
  if (Array.isArray(stored.personalDays)) return validDays(stored.personalDays).filter((d) => d !== except);
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => {
    const there = dayOf(stored, d);
    if (d === except || !there.length || clubs.some((club) => isDeepStrictEqual(there, dayOf(club, d)))) return false;
    if (there.some(hasOwnKey)) return true;
    throw new PersonalWeekUnclear();
  });
}

/** The runner's easy week is being changed right now, and this writes into the same row. Nothing was written. */
export class PersonalWeekBusy extends Error {
  constructor() { super('פעולה אחרת על השבוע הזה עוד לא הסתיימה, והאימון לא נשמר. אפשר לנסות שוב בעוד רגע.'); this.name = 'PersonalWeekBusy'; }
}
const TURN_WAIT_MS = 30_000;

/**
 * Writes the runner's manual week. Returns the new plan id and the week it belongs to. Takes its turn with the easy week's start and return
 * (easy-week-server.ts), which read these rows, wait for Garmin and write them: what was written in between would be lost.
 */
export async function savePersonalWorkout(db: Db, athleteId: string, date: string, workout: ParsedWorkout): Promise<{ planId: string; weekStartDate: string }> {
  const out = await withSendLock(db, athleteId, [EASY_TURN], () => save(db, athleteId, date, workout), { waitMs: TURN_WAIT_MS, stepMs: 500 });
  if (out.busy) throw new PersonalWeekBusy();
  return out.value;
}

async function save(db: Db, athleteId: string, date: string, workout: ParsedWorkout) {
  const weekStartDate = weekStartOf(date);
  const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
  const one: ParsedWorkout = { ...workout, dayOfWeek };

  // Not read = nothing is written: a draft must not be taken for the club's week, nor the week for "no club week".
  const notRead = (e: unknown): never => { throw new Error(`club week: ${(e as { message?: string } | null)?.message}`); };
  const clubRows = await clubRowsOf(db, [weekStartDate]).catch(notRead);
  const clubWeek = (await publishedOf(db, weekStartDate, clubRows).catch(notRead))?.parsed;

  // Only this runner's MANUAL rows for this week: an academy week of theirs is left alone.
  const { data: mine, error: mineErr } = await db
    .from('weekly_plans')
    .select('id, parsed_workouts')
    .eq('athlete_id', athleteId)
    .eq('week_start_date', weekStartDate)
    .order('created_at', { ascending: false });
  if (mineErr) throw new Error(`own rows: ${mineErr.message}`);
  const byHand = ((mine || []) as { id: string; parsed_workouts: Blob }[]).filter(isManualPlan);
  // One row a week. Were there two, the one that holds this day, else the newest; the other is not touched.
  const stored = byHand.find((r) => personalDates(r, weekStartDate).includes(date)) ?? byHand[0];

  const kept = stored ? ownDays(stored.parsed_workouts, [clubWeek, ...clubRows.map((r) => r.parsed_workouts)], dayOfWeek) : [];
  const blob = mergePersonalDays(clubWeek, [...kept.flatMap((d) => dayOf(stored!.parsed_workouts, d)), one]);
  // Another workout inside an easy week (easy-week.ts) leaves it one.
  const easy = (stored?.parsed_workouts as { easyWeek?: unknown } | undefined)?.easyWeek;
  if (easy) blob.easyWeek = easy;
  blob.personalDays = [...kept, dayOfWeek].sort((a, b) => a - b);
  // The runner sees it in their week, with the club's other days as their pack has them (scope.ts). A row from before stays as it is read.
  blob.inOwnWeek = true;

  if (stored) {
    const { data: hit, error } = await db.from('weekly_plans').update({ parsed_workouts: blob }).eq('id', stored.id).eq('athlete_id', athleteId).select('id');
    if (error) throw new Error(`update: ${error.message}`);
    if (!hit?.length) throw new Error('update: the week is not there any more');
    dropPlanCopies();
    return { planId: stored.id, weekStartDate };
  }

  const { data: row, error } = await db
    .from('weekly_plans')
    .insert({ coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStartDate, original_input: 'personal-workout', parsed_workouts: blob, status: 'draft' })
    .select('id')
    .single();
  if (error) throw new Error(`insert: ${error.message}`);
  dropPlanCopies();
  return { planId: (row as { id: string }).id, weekStartDate };
}
