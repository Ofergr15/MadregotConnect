import { EARLIER_WORDS } from '@/lib/garmin/watch-text';
import { notePlanDiff } from '@/lib/watch/plan-diff';
import { notifyAthlete, type NotifyAthleteOptions } from '@/lib/push';
import { coachLinesOf, watchSentCopy } from '@/lib/notifications/watch-push-copy';
import { programWeekUrl } from '@/lib/academy/member-links';
import { israelToday } from '@/lib/utils';
import { firstOpenDay, lastStartedDay } from '@/lib/watch/local-day';
import { ranDeliveries } from '@/lib/watch/ran';
import { randomUUID } from 'crypto';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { serializeWatchWorkout, type WatchWorkoutV1 } from '../serialize';
import { hasWatchSchema, WATCH_TABLES } from '../schema';
import { isSchemaMissing } from '@/lib/supabase/schema-drift';
import type { Db, DeliverWeekInput, DeliverWeekResult, WatchProviderAdapter, WatchTargetAthlete } from '../types';
import { firstDayToSend, hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { deliveredRaceDays, givesWay, personalDeliveryDays, planKind } from '@/lib/garmin/push-week';
import { DAYS_NOT_READ_ERROR } from '../send-words';
import { SEND_RUNNING_ERROR, withSendLock } from '../send-lock';
import { mayReceiveWorkouts, NOT_APPROVED_ERROR } from '../approved';
import { easyHold } from '../easy-hold';
import { monitorStop } from '../monitor-only';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { clearedBy, overAtHome } from '../session-day';
import { isPackKey, isPartOf, notPackSend, packPartKey } from '../pack-row';

/**
 * Apple Watch delivery: write the week for the athlete's iPhone to collect.
 *
 * There is no Apple server to push to. WorkoutKit's `WorkoutScheduler` exists
 * only on the device, so a "delivery" here is a `workout_deliveries` row with
 * `provider='apple'`, a WatchWorkoutV1 in `workout_data`, and a
 * `provider_plan_id` — the UUID the app passes to `WorkoutPlan(_:id:)`, which
 * HealthKit hands back on the finished run (`HKWorkout.workoutPlan`). That id is
 * what attributes the run to this exact plan slot (match-athlete-activities.ts).
 *
 * Rows go in as 'pending' and stay that way until the phone acks that it
 * scheduled them (`POST /api/device/deliveries/ack`) — the same honesty rule the
 * Garmin path keeps with its read-back: 'success' means on the watch, and is the
 * only status `/api/my-watch` reports.
 *
 * Re-pushing is idempotent per (plan, date, workoutKey): the same content keeps
 * its row and its plan id, so the phone has nothing to do; changed content
 * supersedes the old row (the phone is told to remove it) and gets a new id; a
 * part no longer in the push on a date that IS in the push is superseded too —
 * Garmin's "clear that day's earlier workouts" rule, applied per date. The runner's own workout takes the club's or a
 * day session's off its date too, whether the phone has it yet or not: superseded, it is in the phone's `remove` list.
 */

interface LiveRow {
  id: string;
  workout_date: string;
  workout_key: string | null;
  workout_data: (Partial<WatchWorkoutV1> & { unsaid?: boolean }) | null;
}

/** Same calendar math as lib/garmin/push-week.ts (planDayKey), so both providers land on the same date. */
export function workoutDate(weekStartDate: string, dayOfWeek: number): string {
  return planDayKey(weekStartDate, dayOfWeek);
}

/**
 * athletes.max_hr_bpm (migration 103), read here rather than added to the push
 * routes' athlete select — that select is the Garmin path's, and it stays as it is.
 */
async function loadMaxHr(supabase: Db, athleteId: string): Promise<number | null> {
  try {
    const { data } = await supabase.from('athletes').select('max_hr_bpm').eq('id', athleteId).maybeSingle();
    const value = Number((data as { max_hr_bpm?: unknown } | null)?.max_hr_bpm);
    return value > 0 ? value : null;
  } catch {
    return null;
  }
}

interface OtherRow { id: string; plan_id: string | null; workout_key: string | null; workout_date: string }

const keyOf = (w: ParsedWorkout, i: number) => w.workoutKey || `idx-${w.dayOfWeek}-${i}`;

export async function enqueueAppleWeek(
  input: DeliverWeekInput,
  now = new Date(),
  /** What the runner's own workouts take the place of, by date. */
  others: OtherRow[] = [],
): Promise<{ inserted: number; kept: number; superseded: number; stayed?: Set<ParsedWorkout> }> {
  const { supabase, athlete, weekStartDate, planId, paceTarget } = input;
  const packKey = !planId && isPackKey(input.deliveryKey) ? input.deliveryKey : null;
  // A session that was moved to a later day is not pulled back to its own one when that is over (as in lib/garmin/push-week.ts).
  const over = overAtHome(input.plannedWorkouts, (d) => workoutDate(weekStartDate, d), israelToday(now));
  let stays = over.stays([]);
  if (planId && over.keys.length) {
    const { data, error } = await supabase.from('workout_deliveries').select('id, workout_key, workout_date')
      .eq('athlete_id', athlete.id).eq('provider', 'apple').eq('plan_id', planId).in('workout_key', over.keys)
      .is('superseded_at', null).in('status', ['pending', 'success']);
    if (error) throw new Error(`Could not read Apple deliveries: ${error.message}`);
    stays = over.stays(data || []);
  }
  const stayed = stays.sessions.size ? { stayed: stays.sessions } : {};
  const plannedWorkouts = input.plannedWorkouts.filter((w) => !stays.sessions.has(w));
  const paceProfile = (athlete.groups?.pace_profile || {}) as StoredPaceProfile;
  const maxHrBpm = athlete.max_hr_bpm !== undefined ? athlete.max_hr_bpm : await loadMaxHr(supabase, athlete.id);

  // A rest row (no steps) queues nothing; its day is still cleared of what was queued before.
  const planned = plannedWorkouts.map((w, i) => ({ w, i })).filter(({ w }) => hasSteps(w)).map(({ w, i }) => ({
    key: packKey ? packPartKey(packKey, keyOf(w, i)) : keyOf(w, i),
    date: workoutDate(weekStartDate, w.dayOfWeek),
    workout: serializeWatchWorkout(w, { paceProfile, maxHrBpm, alerts: paceTarget }),
    // The same workout in the words of before stays as it is: only our words changed (lib/garmin/watch-text).
    before: EARLIER_WORDS.map((text) => serializeWatchWorkout(w, { paceProfile, maxHrBpm, alerts: paceTarget, text }).hash),
  }));
  const dates = [...new Set(plannedWorkouts.map((w) => workoutDate(weekStartDate, w.dayOfWeek)))];
  if (dates.length === 0) return { inserted: 0, kept: 0, superseded: 0, ...stayed };

  let query = supabase
    .from('workout_deliveries')
    .select('id, workout_date, workout_key, workout_data')
    .eq('athlete_id', athlete.id)
    .eq('provider', 'apple')
    .in('workout_date', dates)
    .is('superseded_at', null)
    .in('status', ['pending', 'success']);
  query = planId ? query.eq('plan_id', planId) : query.is('plan_id', null);
  const { data: liveData, error: liveError } = await query;
  if (liveError) throw new Error(`Could not read Apple deliveries: ${liveError.message}`);
  // A pack's library workout and a one-day session both have no plan, and stay beside each other: a send replaces only its own.
  const live = ((liveData || []) as LiveRow[]).filter((r) => (packKey ? isPartOf(packKey, r) : notPackSend(r)));

  const stamp = now.toISOString();
  const supersede: string[] = [];
  const inserts: Record<string, unknown>[] = [];
  const claimed = new Set<string>();
  let kept = 0;

  for (const p of planned) {
    const same = live.filter((r) => r.workout_date === p.date && r.workout_key === p.key);
    const keep = same.find((r) => r.workout_data?.hash === p.workout.hash && !claimed.has(r.id))
      ?? same.find((r) => !!r.workout_data?.hash && p.before.includes(r.workout_data.hash) && !claimed.has(r.id));
    if (keep) {
      claimed.add(keep.id);
      kept++;
      // The ack speaks for the last send. Its row is the same one, and the phone has nothing to do.
      const { unsaid, ...workout } = keep.workout_data ?? {};
      if (!!unsaid !== !!input.unsaid) {
        const { error } = await supabase.from('workout_deliveries').update({ workout_data: input.unsaid ? { ...workout, unsaid: true } : workout }).eq('id', keep.id);
        if (error) noteSwallowed('watch.apple.mark', error);
      }
      continue;
    }
    inserts.push({
      plan_id: planId,
      athlete_id: athlete.id,
      workout_date: p.date,
      workout_key: p.key,
      workout_data: input.unsaid ? { ...p.workout, unsaid: true } : p.workout,
      status: 'pending',
      provider: 'apple',
      provider_plan_id: randomUUID(),
    });
  }
  // Everything live on a pushed date that this push didn't keep is out of date, but for a session moved there from a
  // day that is not in it (../session-day).
  const cleared = clearedBy(plannedWorkouts, input.leave);
  for (const r of live) if (!claimed.has(r.id) && !stays.rows.has(r.id) && cleared(r)) supersede.push(r.id);
  // Only on a day this send really holds: a workout of theirs is queued there, or it is their rest day.
  const replaced = others.filter((r) => dates.includes(String(r.workout_date).slice(0, 10)));
  supersede.push(...replaced.map((r) => r.id));

  // New rows first: a failure between the two writes leaves the old version
  // live (the phone keeps it) rather than nothing at all.
  if (inserts.length) {
    const { error } = await supabase.from('workout_deliveries').insert(inserts);
    if (error) throw new Error(`Could not queue Apple deliveries: ${error.message}`);
  }
  if (supersede.length) {
    const { error } = await supabase
      .from('workout_deliveries')
      .update({ superseded_at: stamp })
      .in('id', supersede);
    if (error) {
      // The other workout is still there, so the new one steps back: one of them on the day, as before the send.
      if (replaced.length && inserts.length) {
        const { error: backError } = await supabase.from('workout_deliveries').update({ superseded_at: stamp })
          .eq('athlete_id', athlete.id).in('provider_plan_id', inserts.map((r) => r.provider_plan_id as string));
        if (backError) noteSwallowed('watch.apple.stepBack', backError);
      }
      throw new Error(`Could not supersede Apple deliveries: ${error.message}`);
    }
  }
  return { inserted: inserts.length, kept, superseded: supersede.length, ...stayed };
}

/** Athletes (from `ids`) with a live, scheduler-authorized Apple device. Empty before 138. */
export async function loadAppleAthleteIds(supabase: Db, ids: string[], opts: { orThrow?: boolean } = {}): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  try {
    // `orThrow` (a caller that counts): the probe answers "no" to a failed read too, so the read itself decides.
    if (!opts.orThrow && !(await hasWatchSchema(supabase))) return new Set();
    const { data, error } = await supabase
      .from(WATCH_TABLES.devices)
      .select('athlete_id')
      .in('athlete_id', ids)
      .is('revoked_at', null)
      .eq('scheduler_authorized', true);
    if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
    if (error || !Array.isArray(data)) return new Set();
    return new Set((data as Array<{ athlete_id: string }>).map((r) => r.athlete_id));
  } catch (err) {
    if (opts.orThrow) throw err;
    return new Set();
  }
}

/**
 * Whose day it is, by the very functions that say so for Garmin. `kept`: days this send leaves alone. For the club's week and a
 * day session, the runner's own (their coach's or their own week, its rest days too); for their own week, the day of a race
 * staff wrote for them. `others`: what their own week takes the place of, but for one already run. Throws when not read.
 */
async function whoseDays({ supabase, athlete, planId, weekStartDate, plannedWorkouts, today }: DeliverWeekInput): Promise<{ own: boolean; kept: Set<string>; others: OtherRow[] }> {
  if (await planKind(supabase, planId, athlete.id) !== 'personal') {
    return { own: false, kept: await personalDeliveryDays(supabase, athlete.id, weekStartDate, { orThrow: true, live: true }), others: [] };
  }
  const kept = await deliveredRaceDays(supabase, athlete.id, weekStartDate, planId, { live: true });
  const { data, error } = await supabase.from('workout_deliveries').select('id, plan_id, workout_key, workout_date')
    .eq('athlete_id', athlete.id).eq('provider', 'apple').is('superseded_at', null).in('status', ['pending', 'success'])
    .in('workout_date', [...new Set(plannedWorkouts.map((w) => workoutDate(weekStartDate, w.dayOfWeek)))]);
  if (error) throw error;
  const others = ((data || []) as OtherRow[]).filter((r) => givesWay(r, planId));
  if (!others.length) return { own: true, kept, others };
  const ran = new Set((await ranDeliveries(supabase, athlete.id, weekStartDate, lastStartedDay(today))).map((r) => r.id));
  return { own: true, kept, others: others.filter((r) => !ran.has(r.id)) };
}

export const appleProvider: WatchProviderAdapter = {
  id: 'apple',
  isConnected: (athlete: WatchTargetAthlete, ctx) => !!ctx?.appleAthleteIds?.has(athlete.id),
  async deliverWeek(input: DeliverWeekInput): Promise<DeliverWeekResult> {
    const base = { athleteId: input.athlete.id, athleteName: input.athlete.name, provider: 'apple' as const };
    let unread = false as boolean;
    try {
      if (!(await hasWatchSchema(input.supabase))) {
        return { ...base, status: 'failed', error: 'Apple Watch delivery is not enabled yet' };
      }
      // The same rule as the Garmin door (lib/garmin/push-week.ts).
      if (!input.mayGo && !(await mayReceiveWorkouts(input.supabase, input.athlete.id))) {
        return { ...base, status: 'failed', error: NOT_APPROVED_ERROR };
      }
      const stop = input.mayGo ? null : await monitorStop(input.supabase, input.athlete.id, input.planId);
      if (stop) return { ...base, status: 'failed', ...stop };
      const hold = input.mayGo ? null : await easyHold(input.supabase, input.athlete.id, input.planId);
      if (hold && 'stop' in hold) return { ...base, status: 'failed', ...hold.stop };
      if (hold) {
        const may = input.plannedWorkouts.filter((w) => hold.may(workoutDate(input.weekStartDate, w.dayOfWeek)));
        if (input.plannedWorkouts.length && !may.length) return { ...base, ...(hold.none ? { status: 'failed', ...hold.none } : { status: 'success', nothingSent: true, behind: true }) };
        input = { ...input, plannedWorkouts: may };
      }
      // A day that has passed is not queued for the phone (lib/garmin/push-week.ts does the same).
      const ahead = input.plannedWorkouts.filter((w) => workoutDate(input.weekStartDate, w.dayOfWeek) >= firstOpenDay(input.today));
      if (input.plannedWorkouts.length && !ahead.length) return { ...base, status: 'success', nothingSent: true, behind: true };
      input = { ...input, plannedWorkouts: ahead };
      const days = input.plannedWorkouts.map((w) => workoutDate(input.weekStartDate, w.dayOfWeek));
      let kept = false as boolean;
      let own = false as boolean;
      // Whose day it is, is read once no other send of theirs is running. Not read = nothing is queued.
      const enqueue = async () => {
        const whose = input.plannedWorkouts.length ? await whoseDays(input).catch((cause: unknown) => {
          unread = true;
          throw new Error(DAYS_NOT_READ_ERROR, { cause });
        }) : null;
        own = !!whose?.own;
        const going = input.plannedWorkouts.filter((w) => !whose?.kept.has(workoutDate(input.weekStartDate, w.dayOfWeek)));
        kept = going.length < input.plannedWorkouts.length;
        input = { ...input, plannedWorkouts: going };
        notePlanDiff({ supabase: input.supabase, athleteId: input.athlete.id, planId: input.planId, weekStartDate: input.weekStartDate, workouts: input.plannedWorkouts,
          paceProfile: input.athlete.groups?.pace_profile, paceTarget: input.paceTarget, from: input.from });
        return enqueueAppleWeek(input, undefined, whose?.others);
      };
      const out = input.lockHeld
        ? { busy: false, value: await enqueue() }
        : await withSendLock(input.supabase, input.athlete.id, days, enqueue);
      if (out.busy) return { ...base, status: 'failed', error: SEND_RUNNING_ERROR, busy: true };
      // Every day is kept: the answers Garmin gives. Their own days are "success" with nothing new; a race's are "nothing sent".
      if (kept && !input.plannedWorkouts.length) return { ...base, status: 'success', workoutIds: [], ...(own ? { nothingSent: true as const } : { sentDates: [] }) };
      const stayed = out.value.stayed;
      const queued = input.plannedWorkouts.filter((w) => !stayed?.has(w));
      if (stayed && !queued.length) return { ...base, status: 'success', nothingSent: true, behind: true };
      // Step 1 of 2: "sent" — the workouts are queued for the iPhone, not yet on
      // the watch. Step 2 ("on your watch") goes out from the device ack
      // (api/device/deliveries/ack), once the phone confirms it scheduled them.
      const running = queued.filter(hasSteps);
      const message = (): NotifyAthleteOptions => ({
        athleteId: input.athlete.id,
        kind: 'plan_pushed',
        copy: (locale) => watchSentCopy(locale, running, { ...input.pushCopy, weekStartDate: input.weekStartDate, today: israelToday() }),
        url: programWeekUrl(input.weekStartDate),
        tag: `plan-push-${input.planId || input.weekStartDate}`,
        category: 'program',
      });
      if (input.hand && running.length) input.hand(message(), out.value.superseded > 0, coachLinesOf(running, input.pushCopy?.lines));
      else if (input.notify !== false && running.length && await mayTellOf(input.supabase, input.weekStartDate, input.athlete.id, 'watch', { today: israelToday(), news: false, plan: { planId: input.planId } })) {
        try {
          await notifyAthlete(message());
        } catch (err) { noteSwallowed('watch.apple.push', err); /* best-effort — never let a push failure affect the delivery */ }
      }
      // Which days went is said only when some did not.
      const sentDates = kept ? { sentDates: [...new Set(running.map((w) => workoutDate(input.weekStartDate, w.dayOfWeek)))] } : {};
      return { ...base, status: 'success', queued: true, ...sentDates };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      if (input.planId) {
        try {
          await input.supabase.from('workout_deliveries').insert({
            plan_id: input.planId,
            athlete_id: input.athlete.id,
            workout_date: firstDayToSend(input.plannedWorkouts, input.weekStartDate, israelToday()),
            workout_data: {},
            status: 'failed',
            error_message: message,
            provider: 'apple',
          });
        } catch {
          /* the failure is already being reported */
        }
      }
      return { ...base, status: 'failed', error: message, ...(unread ? { notReadOnly: true as const } : {}) };
    }
  },
};
