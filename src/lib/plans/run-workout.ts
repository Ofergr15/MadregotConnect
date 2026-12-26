import type { SupabaseClient } from '@supabase/supabase-js';
import type { ParsedWorkout } from '@/lib/ai/types';
import { mainWorkoutOf } from '@/lib/academy/trainee-today';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { normalizeParsedWorkouts } from './normalize-plan';
import { extractWorkouts } from './workout-parsing';
import { daySessions, tellsWorkoutsApart } from './day-sessions';

/**
 * The workouts of a trainee's own day that has more than one, each a list of its parts, or null: then the day is
 * measured whole, as it always was (before the start day, the club's week, one workout).
 */
export function ownDayWorkouts(plan: { athlete_id?: string | null; parsed_workouts: unknown }, date: string): { sessions: ParsedWorkout[][]; weekWith: (parts: ParsedWorkout[]) => { workouts: ParsedWorkout[] } } | null {
  if (!plan.athlete_id || !tellsWorkoutsApart(date)) return null;
  // Normalized: a week saved before the keys has them too.
  const all = extractWorkouts(normalizeParsedWorkouts(plan.parsed_workouts));
  const dow = new Date(`${date}T12:00:00Z`).getUTCDay();
  const sessions = daySessions(all.filter((w) => w.dayOfWeek === dow));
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
