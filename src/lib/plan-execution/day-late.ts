import type { createServerClient } from '@/lib/supabase/server';
import { resolveClubScope } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';
import { DAY_LATE_FROM } from './grade-dates';

/**
 * Row 90: Saturday's workout done on Sunday is Saturday's. Sunday starts the next plan week, so it was missed there and
 * graded here against another workout. One day late at most, and only a run started from that workout on the watch: the
 * matcher (plans/match-athlete-activities.ts) ties it to the week before, and every screen reads that tie from here.
 */
type Db = ReturnType<typeof createServerClient>;
/** Run id → the plan week (Sunday) it is Saturday's of. */
export type LateRuns = Map<string, string>;

const SATURDAY = 'day-6-';
/** The watch itself named the workout. */
export const WATCH_METHODS = ['garmin_workout', 'apple_workout'];
export const isSaturdayKey = (key: string | null | undefined): boolean => !!key?.startsWith(SATURDAY);
export const isSunday = (date: string): boolean => new Date(`${date}T12:00:00Z`).getUTCDay() === 0;

/** The first day it is for, or null = off. Not read throws, as in lateRuns: taken for "off", a run would lose its Saturday and its grade. */
export async function dayLateSince(db: Db): Promise<string | null> {
  if (!DAY_LATE_FROM) return null;
  const { rows, failed } = await readEnablementRows(['athlete_saturday_run_on_sunday'], db);
  if (failed) throw new Error('the switch athlete_saturday_run_on_sunday could not be read');
  return resolveClubScope('athlete_saturday_run_on_sunday', rows ?? []) ? DAY_LATE_FROM : null;
}

/**
 * Which of these runs are Saturday's. `copies`: recordings that were dropped, each with the one kept in its place.
 * Asked only for Sundays from the first day on. Not read throws: the run would be graded by another workout.
 */
export async function lateRuns(db: Db, since: string | null, runs: Array<{ id: string; start_time: string }>, copies: Map<string, string> = new Map()): Promise<LateRuns> {
  const out: LateRuns = new Map();
  if (!since) return out;
  const dates = new Map(runs.map((r) => [r.id, activityLocalDateStr(r.start_time)]).filter(([, d]) => d >= since && isSunday(d)) as Array<[string, string]>);
  const ids = [...dates.keys()];
  const ties: Array<{ activity_id: string; weekly_plan_id: string; workout_key: string }> = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('activity_plan_matches').select('activity_id, weekly_plan_id, workout_key')
      .in('activity_id', ids.slice(i, i + 200)).in('match_method', WATCH_METHODS);
    if (error) throw error;
    ties.push(...((data || []) as typeof ties).filter((m) => isSaturdayKey(m.workout_key)));
  }
  if (!ties.length) return out;
  const { data, error } = await db.from('weekly_plans').select('id, week_start_date').in('id', [...new Set(ties.map((m) => m.weekly_plan_id))]);
  if (error) throw error;
  const weekOf = new Map(((data || []) as Array<{ id: string; week_start_date: string }>).map((p) => [p.id, String(p.week_start_date).slice(0, 10)]));
  for (const m of ties) {
    const week = weekOf.get(m.weekly_plan_id);
    if (week && addDaysToDateStr(week, 7) === dates.get(m.activity_id)) out.set(copies.get(m.activity_id) ?? m.activity_id, week);
  }
  return out;
}

/** One runner's runs of a plan week, for grading: Saturday's run of the week before is not here, and this week's own is. */
export function runsOfWeek<T extends { id: string; date: string }>(acts: T[], week: string, late: LateRuns): T[] {
  const end = addDaysToDateStr(week, 6);
  return acts.filter((a) => (late.get(a.id) ?? (a.date >= week && a.date <= end ? week : null)) === week);
}
