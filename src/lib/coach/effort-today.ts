import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;
interface RunRow { athlete_id: string; distance: number | null; garmin_activity_id: number | null; strava_activity_id: number | null }
interface AnswerRow { athlete_id: string; garmin_activity_id: number | null; difficulty: number | null; created_at: string }

/** An answer is kept under its run's number (api/workout-feedback). One given while only Strava had the run stays under the Strava id below zero. */
export function effortOf(runs: RunRow[], answers: AnswerRow[]): number | null {
  for (const run of [...runs].sort((a, b) => (Number(b.distance) || 0) - (Number(a.distance) || 0))) {
    const names = [run.garmin_activity_id, run.strava_activity_id == null ? null : -Number(run.strava_activity_id)].filter((n) => n != null).map(Number);
    const said = answers
      .filter((f) => f.garmin_activity_id != null && names.includes(Number(f.garmin_activity_id)) && f.difficulty != null && f.difficulty >= 1 && f.difficulty <= 10)
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (said) return said.difficulty;
  }
  return null;
}

/**
 * How hard the runs of `day` were, 1 to 10, as each runner answered after the longest of them that has an answer.
 * `runs`: the runs of that day, one runner may have several. A runner with a run and no answer is in the map with null.
 * null in place of the map = it was not read: nobody may be said to have not answered.
 */
export async function effortOfDay(db: Db, day: string, runs: Array<{ id: string; athlete_id: string }>): Promise<Map<string, number | null> | null> {
  if (!runs.length) return new Map();
  const who = [...new Set(runs.map((r) => r.athlete_id))];
  const [runRes, answerRes] = await Promise.all([
    db.from('athlete_activities').select('athlete_id, distance, garmin_activity_id, strava_activity_id').in('id', runs.map((r) => r.id)),
    // The answers of the club to one day's runs: far under the 1000 rows a read returns.
    db.from('workout_feedback').select('athlete_id, garmin_activity_id, difficulty, created_at').in('athlete_id', who)
      .gte('created_at', `${addDaysToDateStr(day, -1)}T00:00:00Z`).order('created_at', { ascending: false }),
  ]);
  if (runRes.error || answerRes.error) {
    console.error('effort of the day not read', (runRes.error ?? answerRes.error)?.message);
    return null;
  }
  const mine = <T extends { athlete_id: string }>(rows: T[] | null, id: string) => (rows ?? []).filter((r) => r.athlete_id === id);
  return new Map(who.map((id) => [id, effortOf(mine(runRes.data as RunRow[] | null, id), mine(answerRes.data as AnswerRow[] | null, id))]));
}
