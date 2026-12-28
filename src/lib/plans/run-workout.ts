import type { SupabaseClient } from '@supabase/supabase-js';
import type { ParsedWorkout } from '@/lib/ai/types';
import { mainWorkoutOf } from '@/lib/academy/trainee-today';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { normalizeParsedWorkouts } from './normalize-plan';
import { extractWorkouts } from './workout-parsing';
import { clubDaySessions, daySessions, tellsClubWorkoutsApart, tellsWorkoutsApart } from './day-sessions';

/**
 * The workouts of a day that has more than one, each a list of its parts, or null: then the day is measured whole, as it
 * always was (before the start day, one workout). The club's week has a start day of its own, and only a morning and an
 * evening are two there (day-sessions.ts).
 */
export function ownDayWorkouts(plan: { athlete_id?: string | null; parsed_workouts: unknown }, date: string): { sessions: ParsedWorkout[][]; weekWith: (parts: ParsedWorkout[]) => { workouts: ParsedWorkout[] } } | null {
  const own = !!plan.athlete_id;
  if (!(own ? tellsWorkoutsApart : tellsClubWorkoutsApart)(date)) return null;
  // Normalized: a week saved before the keys has them too.
  const all = extractWorkouts(normalizeParsedWorkouts(plan.parsed_workouts));
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const day = all.filter((w) => w.dayOfWeek === dow);
  const sessions = own ? daySessions(day) : clubDaySessions(day);
  if (sessions.length < 2) return null;
  // The other days stay in: a run without a pace takes the week's easy pace.
  return { sessions, weekWith: (parts) => ({ workouts: all.filter((w) => w.dayOfWeek !== dow || parts.includes(w)) }) };
}

/** The workout the day is about. */
export const mainOfDay = (sessions: ParsedWorkout[][]): ParsedWorkout[] => {
  const main = mainWorkoutOf(sessions.flat());
  return sessions.find((parts) => !!main && parts.includes(main)) ?? sessions[0];
};

/** Which workout each run was matched to, by run id. Not read, or not matched yet: absent, never a guess. */
export async function workoutKeysOf(db: SupabaseClient, runIds: string[]): Promise<Map<string, string>> {
  const { data, error } = await db.from('activity_plan_matches').select('activity_id, workout_key').in('activity_id', runIds);
  if (error) { noteSwallowed('run-workout.matches', error); return new Map(); }
  return new Map(((data ?? []) as Array<{ activity_id: string; workout_key: string }>).map((r) => [String(r.activity_id), r.workout_key]));
}

/**
 * A day of two workouts and a run with no stored match, or with one to a workout that is no longer in the week: nobody knows
 * which of the two it was, so it is graded by neither (it was graded by the day's first). `own`: the week is the trainee's own, with its own start day and its own rule of what
 * two are (day-sessions.ts). False before the start day, and on any other day.
 */
export function isEitherOfTwo(workouts: ParsedWorkout[], date: string, workoutKey: string | null | undefined, own: boolean): boolean {
  if (!(own ? tellsWorkoutsApart : tellsClubWorkoutsApart)(date)) return false;
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const day = workouts.filter((w) => w.dayOfWeek === dow);
  // A week saved before the keys has none to look for: its match is believed.
  if (workoutKey && (day.some((w) => !w.workoutKey) || workouts.some((w) => w.workoutKey === workoutKey))) return false;
  return (own ? daySessions : clubDaySessions)(day).length > 1;
}
