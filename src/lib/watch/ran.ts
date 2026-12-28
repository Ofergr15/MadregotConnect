import { errorCode } from '@/lib/errors/swallowed';
import type { createServerClient } from '@/lib/supabase/server';

/**
 * WHAT WAS ALREADY RUN OFF THE WATCH. A delivery row whose workout a run came from is the only
 * link between the two (match-athlete-activities stamps `device_confirmed_at`; Garmin's id on the
 * activity says it before that). A send must not put that workout on the watch a second time,
 * and must not delete it: the row takes the mark with it.
 */
export interface RanDelivery { id: string; plan_id: string | null; workout_date: string; workout_key: string | null; garmin_workout_id: string | null }
type Row = RanDelivery & { device_confirmed_at?: string | null };

export async function ranDeliveries(db: ReturnType<typeof createServerClient>, athleteId: string, from: string, to: string): Promise<RanDelivery[]> {
  if (from > to) return [];
  try {
    const { data, error } = await db.from('workout_deliveries')
      .select('id, plan_id, workout_date, workout_key, garmin_workout_id, device_confirmed_at')
      .eq('athlete_id', athleteId).gte('workout_date', from).lte('workout_date', to);
    if (error) throw new Error(error.message);
    const rows = ((data || []) as Row[]).map((r) => ({ ...r, workout_date: String(r.workout_date).slice(0, 10) }));
    const open = rows.filter((r) => !r.device_confirmed_at && r.garmin_workout_id).map((r) => r.garmin_workout_id as string);
    const used = new Set<string>();
    if (open.length) {
      const { data: runs, error: runsError } = await db.from('athlete_activities').select('garmin_workout_id').eq('athlete_id', athleteId).in('garmin_workout_id', open);
      if (runsError) console.warn('[ran] activities not read', errorCode(runsError));
      for (const r of (runs || []) as Array<{ garmin_workout_id: string | null }>) if (r.garmin_workout_id) used.add(String(r.garmin_workout_id));
    }
    return rows.filter((r) => r.device_confirmed_at || (r.garmin_workout_id && used.has(String(r.garmin_workout_id))));
  } catch (e) {
    // Not known = as before this check: a send must not stop over it.
    console.warn('[ran] deliveries not read', errorCode(e));
    return [];
  }
}

/** Pure: this planned session is the one that was run on that date (a row without a key is the whole day's). */
export const wasRun = (ran: RanDelivery[], planId: string | null, date: string, key: string | null | undefined): boolean =>
  ran.some((r) => r.plan_id === planId && r.workout_date === date && (!r.workout_key || !key || r.workout_key === key));

/**
 * The highest place on this day that a workout of this plan had for them, by what was sent and by what was run (0 = none). A
 * workout that left the plan keeps its record, and its key with it. Throws when it is not known.
 */
export async function lastPartOnRecord(db: ReturnType<typeof createServerClient>, athleteId: string, planId: string, dayOfWeek: number): Promise<number> {
  const [sent, matched] = await Promise.all([
    db.from('workout_deliveries').select('workout_key').eq('athlete_id', athleteId).eq('plan_id', planId),
    db.from('activity_plan_matches').select('workout_key').eq('athlete_id', athleteId).eq('weekly_plan_id', planId),
  ]);
  const failed = sent.error || matched.error;
  if (failed) throw failed;
  const keys = [...(sent.data || []), ...(matched.data || [])] as Array<{ workout_key: string | null }>;
  return Math.max(0, ...keys.map((r) => {
    const at = /^day-(\d)-part-(\d+)/.exec(r.workout_key ?? '');
    return at && Number(at[1]) === dayOfWeek ? Number(at[2]) : 0;
  }));
}
