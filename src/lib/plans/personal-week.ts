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
// /api/my-watch send it instead of the club week — lib/watch/own-week.ts), replace the
// runner's previous manual row for that week. Nobody else's rows are read for writing.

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

  const blob = mergePersonalDays((club as { parsed_workouts?: unknown } | null)?.parsed_workouts, [one]);
  blob.personalDays = [dayOfWeek];

  // Only this runner's MANUAL rows for this week: an academy week of theirs is left alone.
  const { data: mine, error: mineErr } = await db
    .from('weekly_plans')
    .select('id, parsed_workouts')
    .eq('athlete_id', athleteId)
    .eq('week_start_date', weekStartDate);
  if (mineErr) throw new Error(`own rows: ${mineErr.message}`);
  const stale = ((mine || []) as { id: string; parsed_workouts: unknown }[]).filter(isManualPlan).map((r) => r.id);
  if (stale.length) {
    const { error } = await db.from('weekly_plans').delete().in('id', stale).eq('athlete_id', athleteId);
    if (error) throw new Error(`replace: ${error.message}`);
  }

  const { data: row, error } = await db
    .from('weekly_plans')
    .insert({ coach_id: COACH_ID, athlete_id: athleteId, week_start_date: weekStartDate, original_input: 'personal-workout', parsed_workouts: blob, status: 'draft' })
    .select('id')
    .single();
  if (error) throw new Error(`insert: ${error.message}`);
  return { planId: (row as { id: string }).id, weekStartDate };
}
