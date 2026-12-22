/**
 * The week board's monitoring reads (flag `academy_monitoring_v1`, lib/academy/monitoring.ts):
 * one trainee's self-reports, pain reports and run questionnaires for one plan week.
 * Server-only. Every read degrades to "nothing said": a missing table or a failed query
 * costs the RPE and pain cells, never the board. Nothing here writes (no read/seen stamps).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { feedbackKeysOf } from './board-server';
import { addDaysToDateStr } from '@/lib/utils';
import {
  dayPain, dayRpe, indexDays,
  type DayPain, type DayRpe, type PainReportRow, type RunFeedback, type TraineeReportRow,
} from './monitoring';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

export interface WeekMonitoring {
  /** A day's RPE and pain, given the runs (athlete_activities ids) that belong to the row. */
  forDay(date: string, activityIds: string[]): { rpe: DayRpe | null; pain: DayPain | null };
}

const rowsOf = <T>(res: { data: unknown; error: unknown }): T[] => (res.error ? [] : ((res.data as T[] | null) ?? []));

export async function loadWeekMonitoring(
  supabase: Db,
  input: { athleteId: string; weekStart: string; weekEnd: string; activityIds: string[] },
): Promise<WeekMonitoring> {
  const { athleteId, weekStart, weekEnd } = input;
  const ids = [...new Set(input.activityIds.filter(Boolean))];
  const [reportsRes, painRes, actsRes] = await Promise.all([
    supabase
      .from('academy_trainee_reports')
      .select('workout_date, rpe, pain, pain_area, pain_level')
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
    forDay(date, activityIds) {
      if (date < weekStart || date > weekEnd) return { rpe: null, pain: null };
      const runs = activityIds.map(id => fbByActivity.get(id));
      return { rpe: dayRpe(index, date, runs), pain: dayPain(index, date, runs) };
    },
  };
}
