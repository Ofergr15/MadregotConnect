import { isDeepStrictEqual } from 'node:util';
import { COACH_ID } from '@/lib/constants';
import { isManualPlan } from '@/lib/plans/scope-server';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { createServerClient } from '@/lib/supabase/server';
import { planDayKey } from '@/lib/plans/workout-parsing';

// A race (or any one-off) workout written for ONE runner: the TypeScript twin of the SQL
// function add_personal_workout (migration 176), so staff can do from a screen what was
// done for NYC (11-01) and Valencia (12-06) by pasting SQL and a console fetch.
//
// The rule is the SQL's, unchanged: take the club's week for that Sunday, swap the given
// days into `workouts` and every pace group, flag the blob `manual: true` (which makes
// /api/my-watch send it instead of the club week — lib/watch/own-week.ts). Nobody else's
// rows are read for writing.
//
// One thing is not the SQL's: a second workout in the same week. The SQL takes all of the runner's days in one call and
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

/** One day of a stored week, from whichever variant it carries. */
function dayOf(blob: unknown, day: number): ParsedWorkout[] {
  const b = (blob ?? {}) as Record<string, unknown>;
  for (const list of [b.workouts, ...GROUP_KEYS.map((k) => (b[k] as { workouts?: unknown } | undefined)?.workouts)]) {
    const found = (Array.isArray(list) ? (list as ParsedWorkout[]) : []).filter((w) => w.dayOfWeek === day);
    if (found.length) return found;
  }
  return [];
}

/**
 * The runner's own days in a week made by hand, but for `except`. A week that does not name them (written before
 * 2026-12-24, or by the SQL): a day that is the club's as it is now is not theirs, one with this screen's own key is;
 * any other day could be either, so it throws.
 */
function ownDays(stored: Blob, club: unknown, except: number): number[] {
  const named = stored.personalDays;
  if (Array.isArray(named)) return named.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6 && d !== except);
  return [0, 1, 2, 3, 4, 5, 6].filter((d) => {
    const there = dayOf(stored, d);
    if (d === except || !there.length || isDeepStrictEqual(there, dayOf(club, d))) return false;
    if (there.some((w) => w.workoutKey?.startsWith('personal-'))) return true;
    throw new PersonalWeekUnclear();
  });
}

/** Writes the runner's manual week. Returns the new plan id and the week it belongs to. */
export async function savePersonalWorkout(db: Db, athleteId: string, date: string, workout: ParsedWorkout) {
  const weekStartDate = weekStartOf(date);
  const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
  const one: ParsedWorkout = { ...workout, dayOfWeek };

  const { data: club, error: clubErr } = await db
    .from('weekly_plans')
    .select('parsed_workouts')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStartDate)
    .is('athlete_id', null)
    .order('status', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (clubErr) throw new Error(`club week: ${clubErr.message}`);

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

  const clubWeek = (club as { parsed_workouts?: unknown } | null)?.parsed_workouts;
  const kept = stored ? ownDays(stored.parsed_workouts, clubWeek, dayOfWeek) : [];
  const blob = mergePersonalDays(clubWeek, [...kept.flatMap((d) => dayOf(stored!.parsed_workouts, d)), one]);
  blob.personalDays = [...kept, dayOfWeek].sort((a, b) => a - b);

  if (stored) {
    const { data: hit, error } = await db.from('weekly_plans').update({ parsed_workouts: blob }).eq('id', stored.id).eq('athlete_id', athleteId).select('id');
    if (error) throw new Error(`update: ${error.message}`);
    if (!hit?.length) throw new Error('update: the week is not there any more');
    return { planId: stored.id, weekStartDate };
  }

  const { data: row, error } = await db
    .from('weekly_plans')
    .insert({ coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStartDate, original_input: 'personal-workout', parsed_workouts: blob, status: 'draft' })
    .select('id')
    .single();
  if (error) throw new Error(`insert: ${error.message}`);
  return { planId: (row as { id: string }).id, weekStartDate };
}
