import type { ParsedWorkout } from '@/lib/ai/types';
import { isFeatureEnabled } from '@/lib/features/server';
import { convertToGarminWorkout, watchName } from '@/lib/garmin/converter';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { isWhatWasSent } from '@/lib/garmin/watch-text';
import { hasSteps } from '@/lib/plans/workout-parsing';
import type { createServerClient } from '@/lib/supabase/server';
import type { RanDelivery } from './ran';

/**
 * WHICH OF THE DAY'S WORKOUTS WAS RUN, WHEN THE DAY HAS CHANGED SINCE (`watch_ran_by_content`, off).
 *
 * A session's key says its place on the day. Adding, reordering or removing another one that day gives the workout that was
 * run a new key, and by key alone (./ran `wasRun`) it goes to the watch again, or the one that took its key does not go.
 * So each run is looked for by what was sent, and only then by its name and key:
 *   · the same workout word for word: that one was run, whatever its key;
 *   · else the one with its name, or, with nothing else it could be, the one with its key;
 *   · else, when some workout of the day could be it (new to this watch, as far as our rows say), the day is UNCLEAR:
 *     nothing of that day is sent, and so nothing of it is taken off.
 * A run is never sent again, and its row never goes: the sender leaves every row of `ran`.
 */
export const RAN_BY_CONTENT_FEATURE = 'watch_ran_by_content' as const;

export interface RanSessions { held: Set<ParsedWorkout>; unclear: Set<string> }

interface Row { id: string; workout_key: string | null; workout_date: string; workout_data: unknown; garmin_workout_id: string | null; status: string }

/** null = as before, by key: the switch is off, or nothing of this plan was run on these days. Throws when the rows were not read. */
export async function ranSessions(o: {
  db: ReturnType<typeof createServerClient>; athleteId: string; planId: string | null; workouts: ParsedWorkout[]; dateOf: (dayOfWeek: number) => string;
  ran: RanDelivery[]; paceProfile: StoredPaceProfile; removedKeys?: string[];
}): Promise<RanSessions | null> {
  const { db, athleteId, planId, workouts, ran, removedKeys = [] } = o;
  const dates = new Set(workouts.map((w) => o.dateOf(w.dayOfWeek)));
  const mine = ran.filter((r) => planId && r.plan_id === planId && dates.has(r.workout_date));
  if (!mine.length || !(await isFeatureEnabled(RAN_BY_CONTENT_FEATURE, athleteId, db).catch(() => false))) return null;

  const { data, error } = await db.from('workout_deliveries').select('id, workout_key, workout_date, workout_data, garmin_workout_id, status')
    .eq('athlete_id', athleteId).eq('plan_id', planId!).in('workout_date', [...new Set(mine.map((r) => r.workout_date))]);
  if (error) throw error;
  const rows = ((data || []) as Row[]).map((r) => ({ ...r, workout_date: String(r.workout_date).slice(0, 10) }));
  // Only here: it imports the sender, which asks this file.
  const { sameOnWatch } = await import('./changes');
  // The pace alarms and the coach's note may have been on or off then: neither makes it another workout.
  const ways = [true, false].flatMap((paceTarget) => [true, false].map((note) => ({ paceTarget, note })));
  // One that can't be built is not what was sent; the sender itself says that it can't be.
  const orNot = (ask: () => boolean) => { try { return ask(); } catch { return false; } };
  const isIt = (w: ParsedWorkout, sent: unknown) => !!sent && orNot(() => ways.some((way) => isWhatWasSent((text) => convertToGarminWorkout(w, o.paceProfile, { ...way, text }), sent, sameOnWatch)));
  const named = (w: ParsedWorkout, sent: unknown) => {
    const was = (sent as { workoutName?: unknown } | null)?.workoutName;
    return typeof was === 'string' && !!was && orNot(() => convertToGarminWorkout(w, o.paceProfile, { paceTarget: false }).workoutName === was);
  };

  const out: RanSessions = { held: new Set(), unclear: new Set() };
  for (const date of new Set(mine.map((r) => r.workout_date))) {
    const day = workouts.filter((w) => hasSteps(w) && o.dateOf(w.dayOfWeek) === date);
    const runs = mine.filter((r) => r.workout_date === date).map((r) => ({ key: r.workout_key, sent: rows.find((x) => x.id === r.id)?.workout_data }));
    // A row without a key is the whole day's, as in `wasRun`.
    if (runs.some((r) => !r.key)) { for (const w of day) out.held.add(w); continue; }
    const left = runs.filter((r) => {
      const same = day.filter((w) => isIt(w, r.sent));
      const free = same.filter((w) => !out.held.has(w));
      const one = free.find((w) => w.workoutKey === r.key) ?? free[0];
      if (one) out.held.add(one);
      return !same.length;
    });
    const others = rows.filter((x) => x.workout_date === date && !mine.some((r) => r.id === x.id) && x.garmin_workout_id && x.status !== 'failed');
    for (const r of left) {
      if (removedKeys.includes(r.key!)) continue; // the coach took that one out
      // What has a copy of its own that nobody ran is not the one that was run.
      const could = day.filter((w) => !out.held.has(w) && !others.some((x) => isIt(w, x.workout_data) || (x.workout_key === w.workoutKey && named(w, x.workout_data))));
      if (!could.length) continue;
      const byName = could.filter((w) => named(w, r.sent));
      const byKey = could.find((w) => w.workoutKey === r.key);
      const one = byName.length === 1 && (!byKey || byKey === byName[0]) ? byName[0] : could.length === 1 ? byKey : undefined;
      if (one) out.held.add(one); else out.unclear.add(date);
    }
  }
  return out;
}

/**
 * Of what a send left out as already run (`held`), the days of those that are NOT what was run, by what is on record: neither the
 * same workout (whatever its name) nor the same name. A workout can have the key of one that was run and then left the plan, and
 * then it is on no watch. With nothing on record to tell by, a day is not named. Changes nothing in what is sent.
 */
export async function heldForAnother(o: {
  db: ReturnType<typeof createServerClient>; planId: string | null; held: ParsedWorkout[]; dateOf: (dayOfWeek: number) => string;
  ran: RanDelivery[]; keyOf: (w: ParsedWorkout) => string | null | undefined; paceProfile: StoredPaceProfile;
}): Promise<string[]> {
  const held = o.held.filter(hasSteps);
  const on = (w: ParsedWorkout) => o.ran.filter((r) => r.plan_id === o.planId && r.workout_date === o.dateOf(w.dayOfWeek));
  const ids = [...new Set(held.flatMap((w) => on(w).map((r) => r.id)))];
  if (!ids.length) return [];
  const { data, error } = await o.db.from('workout_deliveries').select('id, workout_data').in('id', ids);
  if (error) throw error;
  const sentAs = new Map(((data || []) as Array<{ id: string; workout_data: unknown }>).map((r) => [r.id, r.workout_data as { workoutName?: unknown } | null]));
  const { sameOnWatch } = await import('./changes');
  const same = (w: ParsedWorkout, sent: { workoutName?: unknown }) => {
    if ([watchName(w), w.name].some((n) => !!n && n.trim() === String(sent.workoutName).trim())) return true;
    return [true, false].some((paceTarget) => [true, false].some((note) => isWhatWasSent(
      (text) => convertToGarminWorkout(w, o.paceProfile, { paceTarget, note, text }), sent,
      (now, was) => sameOnWatch({ ...(now as object), workoutName: '' }, { ...(was as object), workoutName: '' }),
    )));
  };
  const days = held.filter((w) => {
    const key = o.keyOf(w);
    const runs = on(w);
    // By its key it is one of these; held by its content or its name, it is one of any.
    const mine = runs.filter((r) => !r.workout_key || !key || r.workout_key === key);
    const known = runs.map((r) => sentAs.get(r.id)).filter((x): x is { workoutName: string } => typeof x?.workoutName === 'string' && !!x.workoutName);
    if (!mine.length || known.length < runs.length) return false;
    return !known.some((x) => same(w, x));
  }).map((w) => o.dateOf(w.dayOfWeek));
  return [...new Set(days)].sort();
}

/** Is this one not to be sent: it was run, or it is not known which of its day was. */
export const isHeld = (r: RanSessions, w: ParsedWorkout, date: string): boolean => r.held.has(w) || r.unclear.has(date);
