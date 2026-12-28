/**
 * The week board's monitoring reads (flag `academy_monitoring_v1`, lib/academy/monitoring.ts):
 * one trainee's self-reports, pain reports and run questionnaires for one plan week.
 * Server-only. A read that fails costs its RPE and pain cells, never the board, and sets `missing`:
 * an empty cell is then "not known", not "nothing said". A table that is not there yet is nothing
 * said. Nothing here writes (no read/seen stamps).
 */

import type { createServerClient } from '@/lib/supabase/server';
import type { VerifiedCaller } from '@/lib/auth/self-or-staff';
import { runnersCallerSeesAsStaff } from '@/lib/feedback/pain-server';
import { feedbackKeysOf } from './board-server';
import { addDaysToDateStr } from '@/lib/utils';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import { errorCode } from '@/lib/errors/swallowed';
import {
  dayPain, dayRpe, indexDays, runReport,
  type DayPain, type DayRpe, type PainReportRow, type RunFeedback, type TraineeReportRow,
} from './monitoring';

type Db = ReturnType<typeof createServerClient>;

/**
 * Whose reported effort and pain a STAFF caller may read (owner, 22.12): academy trainees only, and of those the ones in
 * the caller's pain scope (staffMaySeePain) — a coach their own, the academy manager and an admin all of them. `ids` is
 * what the route already lets the caller see. The caller's own id, a club runner and a non-staff caller are never in it.
 */
export async function monitoredTrainees(supabase: Db, caller: VerifiedCaller, ids: string[]): Promise<string[]> {
  const scoped = [...(await runnersCallerSeesAsStaff(supabase, caller, ids))];
  if (!scoped.length) return [];
  const { data, error } = await supabase.from('athletes').select('id').in('id', scoped).eq('is_academy', true);
  if (error) throw error;
  return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

const NOTHING = indexDays([], []);

export interface WeekMonitoring {
  /** Some of it could not be read. */
  missing: boolean;
  /** A day's RPE and pain, given the runs (athlete_activities ids) that belong to the row, and those of the day's other rows (`forOther`). */
  forDay(date: string, activityIds: string[], otherRows?: string[]): { rpe: DayRpe | null; pain: DayPain | null };
  /** For the row of a day's other workout: the report about its own run, when the day has two. Else nothing. */
  forOther(date: string, activityIds: string[]): { rpe: DayRpe | null; pain: DayPain | null } | null;
  /** One run's questionnaire alone, with nothing of its day: for a run no workout took. */
  forRun(activityId: string): { rpe: DayRpe | null; pain: DayPain | null };
}

export async function loadWeekMonitoring(
  supabase: Db,
  input: { athleteId: string; weekStart: string; weekEnd: string; activityIds: string[] },
): Promise<WeekMonitoring> {
  const { athleteId, weekStart, weekEnd } = input;
  const ids = [...new Set(input.activityIds.filter(Boolean))];
  let missing = false;
  const rowsOf = <T>(res: { data: unknown; error: unknown }): T[] => {
    if (res.error && !isSchemaMissing(res.error)) {
      console.error('week monitoring: a read failed:', errorCode(res.error));
      missing = true;
    }
    return res.error ? [] : ((res.data as T[] | null) ?? []);
  };
  const [reportsRes, painRes, actsRes] = await Promise.all([
    supabase
      .from('academy_trainee_reports')
      .select('workout_date, activity_id, rpe, pain, pain_area, pain_level')
      .eq('athlete_id', athleteId)
      .gte('workout_date', weekStart)
      .lte('workout_date', weekEnd),
    // Israel days: a UTC day either side, then filtered by the Israel date (indexDays).
    supabase
      .from('pain_reports')
      .select('id, created_at, area, side, severity, effect, status')
      .eq('athlete_id', athleteId)
      .neq('status', 'withdrawn')
      .gte('created_at', `${addDaysToDateStr(weekStart, -1)}T00:00:00Z`)
      .lte('created_at', `${addDaysToDateStr(weekEnd, 1)}T23:59:59Z`),
    ids.length
      ? supabase.from('athlete_activities').select('id, garmin_activity_id, strava_activity_id').eq('athlete_id', athleteId).in('id', ids)
      : Promise.resolve({ data: [], error: null }),
  ]);

  const acts = rowsOf<{ id: string; garmin_activity_id?: unknown; strava_activity_id?: unknown }>(actsRes);
  const keys = [...new Set(acts.flatMap(a => feedbackKeysOf(a)))];
  const fbRes = keys.length
    ? await supabase
      .from('workout_feedback')
      .select('garmin_activity_id, difficulty, pain, pain_detail')
      .eq('athlete_id', athleteId)
      .in('garmin_activity_id', keys)
    : { data: [], error: null };
  const fbByKey = new Map<number, RunFeedback>();
  for (const f of rowsOf<RunFeedback & { garmin_activity_id: number }>(fbRes)) fbByKey.set(Number(f.garmin_activity_id), f);
  const fbByActivity = new Map<string, RunFeedback>();
  for (const a of acts) {
    // The run's own key first, then the pre-upgrade Strava key (board-server feedbackKeysOf).
    const fb = feedbackKeysOf(a).map(k => fbByKey.get(k)).find(Boolean);
    if (fb) fbByActivity.set(String(a.id), fb);
  }

  const index = indexDays(rowsOf<TraineeReportRow>(reportsRes), rowsOf<PainReportRow>(painRes).filter(p => !!p.created_at));
  return {
    missing,
    forDay(date, activityIds, otherRows = []) {
      if (date < weekStart || date > weekEnd) return { rpe: null, pain: null };
      const runs = activityIds.map(id => fbByActivity.get(id));
      return { rpe: dayRpe(index, date, runs, activityIds, otherRows), pain: dayPain(index, date, runs, activityIds, otherRows) };
    },
    forOther: (date, activityIds) => runReport(index, date, activityIds),
    forRun(activityId) {
      const said = [fbByActivity.get(activityId)];
      return { rpe: dayRpe(NOTHING, '', said), pain: dayPain(NOTHING, '', said) };
    },
  };
}
