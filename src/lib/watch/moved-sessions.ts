import type { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { changeOn } from '@/lib/garmin/account-change';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr } from '@/lib/utils';
import { onEarlierOnly } from './session-day';
import type { WatchProvider } from './types';

export interface SentRow { id: string; workout_date: string; workout_key: string | null; status: string; garmin_workout_id: string | null; provider?: string | null; superseded_at?: string | null; error_message?: string | null; created_at: string }

/** On this watch, or queued for the iPhone (such a row has no Garmin id). One that failed, or was taken off or replaced, is not. */
export const stands = (r: SentRow, provider: WatchProvider) => (provider === 'apple'
  ? r.provider === 'apple' && !r.superseded_at && (r.status === 'success' || r.status === 'pending')
  : r.status === 'success' && !!r.garmin_workout_id);

/**
 * The sessions of this plan that stand on another day of the week than the plan has them: a coach moved them for this
 * runner. Only the coach's send knew it, so the runner's own send (own-week.ts) leaves them where they are.
 * `keys`: the sessions, by the key they keep when moved. `rows`: where they stand, not to be cleared.
 * `to`: moved the same way, but only on a Garmin account the runner has left (garmin_account_change): the day of week each goes
 * to now, by its key. Empty while the switch is off.
 * A key that stands twice is where its newest row is. A read that failed throws: it is not "nothing was moved".
 */
export async function movedSessions(
  supabase: ReturnType<typeof createServerClient>,
  o: { athleteId: string; planId: string; week: string; provider: WatchProvider; planned: ParsedWorkout[] },
): Promise<{ keys: Set<string>; rows: Set<string>; to: Record<string, number> }> {
  // The Apple columns only for an Apple Watch: a database without them (./schema.ts) still sends to Garmin.
  const { data, error } = await supabase
    .from('workout_deliveries')
    .select(`id, workout_date, workout_key, status, garmin_workout_id, created_at${o.provider === 'apple' ? ', provider, superseded_at' : ', error_message'}`)
    .eq('athlete_id', o.athleteId)
    .eq('plan_id', o.planId)
    .gte('workout_date', o.week)
    .lte('workout_date', addDaysToDateStr(o.week, 6));
  if (error) throw error;
  const newest = new Map<string, SentRow>();
  const found = (data || []) as unknown as SentRow[];
  for (const r of found) {
    if (!r.workout_key || !stands(r, o.provider)) continue;
    const had = newest.get(r.workout_key);
    if (!had || r.created_at > had.created_at) newest.set(r.workout_key, r);
  }
  const keys = new Set<string>();
  const rows = new Set<string>();
  for (const w of o.planned) {
    const r = w.workoutKey ? newest.get(w.workoutKey) : undefined;
    if (!r || r.workout_date.slice(0, 10) === planDayKey(o.week, w.dayOfWeek)) continue;
    keys.add(w.workoutKey!);
    rows.add(r.id);
  }
  const to: Record<string, number> = {};
  if (o.provider === 'garmin') {
    const left = onEarlierOnly(found, new Set(o.planned.flatMap((w) => w.workoutKey ?? [])), (r) => stands(r, o.provider));
    for (const w of o.planned) {
      const at = w.workoutKey ? left.get(w.workoutKey)?.workout_date.slice(0, 10) : undefined;
      if (at && at !== planDayKey(o.week, w.dayOfWeek)) to[w.workoutKey!] = new Date(`${at}T12:00:00Z`).getUTCDay();
    }
  }
  return { keys, rows, to: Object.keys(to).length && (await changeOn(supabase)) ? to : {} };
}
