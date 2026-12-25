import { onThisAccount } from './account-change';
import { GarminClient } from '@/lib/garmin/client';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import { createServerClient } from '@/lib/supabase/server';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { ParsedWorkout } from '@/lib/ai/types';
import { StoredPaceProfile } from '@/lib/garmin/types';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { notifyAthlete } from '@/lib/push';
import { watchSentCopy, type WatchPushContext } from '@/lib/notifications/watch-push-copy';
import { israelToday } from '@/lib/utils';
import { isManualPlan, ownPlanRowsCount } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { extractWorkouts, firstDayToSend, hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { planPushedUrl } from '@/lib/academy/member-links';
import { SEND_RUNNING_ERROR, withSendLock } from '@/lib/watch/send-lock';
import { DAYS_NOT_READ_ERROR } from '@/lib/watch/send-words';
import { ownRestDays } from '@/lib/watch/own-rest-days';
import { firstOpenDay, lastStartedDay } from '@/lib/watch/local-day';
import { ranDeliveries, wasRun } from '@/lib/watch/ran';
import { mayReceiveWorkouts, NOT_APPROVED_ERROR } from '@/lib/watch/approved';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { clearedBy, overAtHome } from '@/lib/watch/session-day';
import { isPackKey, notPackSend } from '@/lib/watch/pack-row';

/**
 * Putting one athlete's week onto their Garmin account.
 *
 * Lifted out of `POST /api/garmin/push-workouts` unchanged, because there is now
 * a second caller: an athlete pushing their OWN week from the dashboard when the
 * card tells them it isn't on their watch (bc77a4a2). Two copies of this would be
 * two sets of rules about when a delivery may be called a success, and the whole
 * value of the original is that it refuses to say so on anything less than a
 * read-back from Garmin.
 *
 * ⚠️ This function performs no authorization of its own. It writes training onto
 * a real person's watch, so every caller must already have established that it is
 * allowed to: the coach route requires staff, and the athlete route takes the
 * athlete id from the session and nowhere else.
 *
 * The one thing it does check is the TARGET: nothing is written for a runner the club has
 * not approved (lib/watch/approved.ts). It sits here because every Garmin send ends here.
 */

export interface PushResult {
  athleteId: string;
  athleteName: string;
  status: 'success' | 'failed';
  error?: string;
  /** Garmin ids this push created, on success — so a caller with no plan rows can replace them later. */
  workoutIds?: string[];
  /** With 'success': rest days where Garmin still holds the earlier workout, because it refused to delete it. */
  notRemoved?: string[];
  /** With 'success': dates where the new workout is there and the earlier one is too, because Garmin refused to delete it. */
  oldStays?: string[];
  /** On success: the dates that got a workout from this push. */
  sentDates?: string[];
  /** Refused: another send for this runner and one of these days is still running. Nothing was written. */
  busy?: true;
  /** Failed because a read failed, before anything was written to the account or taken off it: the same send can be tried again. */
  notReadOnly?: true;
  /** With 'success': nothing was written, so never call it sent. Every day of this send is one a race written for the runner keeps, or see `behind`. */
  nothingSent?: true;
  /** With `nothingSent`: it was not a race. Every day of the send has passed, or its workout was already run. */
  behind?: true;
  /** With 'failed', for a sender that gave `repeatable`: Garmin was down, and everything this send left is on record. */
  again?: true;
}

/** The athlete row shape this needs — the select lists in both callers must supply it. */
export interface PushTargetAthlete {
  id: string;
  name: string;
  garmin_auth?: unknown;
  is_academy?: boolean | null;
  groups?: { pace_profile?: unknown } | null;
}

export interface PushWeekInput {
  supabase: ReturnType<typeof createServerClient>;
  athlete: PushTargetAthlete;
  plannedWorkouts: ParsedWorkout[];
  weekStartDate: string;
  planId: string | null;
  /** Whether to write pace-zone TARGETS (alerting) rather than info-only text. */
  paceTarget: boolean;
  /** The runner's own date, when their phone said its zone (lib/watch/local-day). Not given = not known. */
  today?: string;
  /**
   * Send the athlete the "new workouts on your watch" push. False for a self-push:
   * they are holding the phone that just did it, so telling them is noise.
   */
  notify?: boolean;
  /** What the push names: the coach's lines from the send sheet and the week's quality days. */
  pushCopy?: WatchPushContext;
  /**
   * Clear a day's earlier workouts once, before its first session, instead of
   * before every session. On a two-a-day the per-session cleanup found the
   * morning run this same push had just created and deleted it off Garmin, so
   * only the evening reached the watch while both rows said success (feedback
   * c2fc7174). Every sender passes true; false only reproduces the old bug.
   */
  cleanDayOnce?: boolean;
  /**
   * Sessions of this plan taken OFF this athlete's week (a custom week's "skip"):
   * their Garmin workouts are deleted and their delivery rows removed, from today
   * on. A skipped session isn't in `plannedWorkouts`, so nothing else would ever
   * take the copy an earlier push put on the watch.
   */
  removedKeys?: string[];
  /**
   * Record the delivery with no plan (a one-day session, lib/day-session/watch.ts): the rows
   * get `plan_id` null and this `workout_key`, so the athlete's watch status (my-watch) sees
   * the day as on the watch. Plan matching reads rows by plan id and never sees them; the
   * plan-keyed cleanups above stay off, the caller replaces its own rows. A pack send's key (lib/watch/pack-row.ts)
   * is replaced here: the same library workout sent again to the same day takes the place of its first copy.
   */
  deliveryKey?: string;
  /** Rows left on the watch though their day is in this send (lib/watch/moved-sessions): the runner's own send gives them. */
  leave?: ReadonlySet<string>;
  /** The caller already holds these days (withSendLock), for work of its own around the send. */
  lockHeld?: boolean;
  /**
   * An earlier copy goes only after its replacement was created and read back; a push that fails takes
   * its own new ones off again, so the watch stays as it was. (Garmin takes two workouts on one day.)
   */
  keepUntilSent?: boolean;
  /**
   * May this runner's week be sent again by itself after a clear 5xx? Asked only then. What was created is on
   * record by then, so the next try can take it off (`again` on the result).
   */
  repeatable?: () => Promise<boolean>;
  /**
   * A try after Garmin was down, by the clock or by a coach's press: an earlier copy that can't be taken off, and that Garmin doesn't say is gone,
   * stops the send before a new one is created beside it.
   */
  neverBeside?: boolean;
}

/** One send at a time per runner and day (lib/watch/send-lock.ts): a second one is refused, with nothing written. */
export async function pushWeekToAthlete(input: PushWeekInput): Promise<PushResult> {
  const { supabase, athlete, plannedWorkouts, weekStartDate, removedKeys = [] } = input;
  // No watch account: `send` answers that without touching anything, so there is nothing to hold.
  if (input.lockHeld || !athlete.garmin_auth) return send(input);
  // A session taken off the week can sit on any of its days.
  const days = removedKeys.length ? [0, 1, 2, 3, 4, 5, 6] : plannedWorkouts.map((w) => w.dayOfWeek);
  const out = await withSendLock(supabase, athlete.id, days.map((d) => planDayKey(weekStartDate, d)), () => send(input));
  return out.busy
    ? { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: SEND_RUNNING_ERROR, busy: true }
    : out.value;
}

async function send({
  supabase,
  athlete,
  plannedWorkouts,
  weekStartDate,
  planId,
  paceTarget,
  today,
  notify = true,
  cleanDayOnce = false,
  pushCopy,
  removedKeys = [],
  deliveryKey,
  leave,
  keepUntilSent = false,
  repeatable,
  neverBeside = false,
}: PushWeekInput): Promise<PushResult> {
  // Rows whose Garmin workout this push deleted to replace it. If the push then
  // fails they are marked failed: they'd otherwise stay 'success', and the
  // athlete's card would say a session is on the watch that this push removed.
  const replacedRowIds: string[] = [];
  // Q-188 PR 2: a token refreshed during the push is written back (finally), success or not.
  let usedGarmin: GarminClient | null = null;
  // With `keepUntilSent`: the earlier copies still on the account, and the new ones nothing has proved yet.
  const waiting = new Map<string, { id: string; garmin_workout_id: string; workout_date: string }>();
  let unproven: string[] = [];
  const sentDates = new Set<string>();
  const oldStays = new Set<string>();
  // The earlier copies Garmin would not delete under a new workout, by delivery row: one can be asked for twice.
  const leftOn = new Map<string, string>();
  // Something was written to the account, or taken off it.
  let touched = false;
  // Asked Garmin to create a workout and has no answer; and one it created and recorded that is on no day yet.
  let creating = false;
  let undated: string | null = null;
  // The day a failure is about: the one being sent, and until then the first one this send is for.
  let failedOn = firstDayToSend(plannedWorkouts, weekStartDate, israelToday());
  try {
    if (!athlete.garmin_auth) {
      return {
        athleteId: athlete.id,
        athleteName: athlete.name,
        status: 'failed',
        error: 'No Garmin auth token',
      };
    }

    // Before anything is deleted, created or recorded.
    if (!(await mayReceiveWorkouts(supabase, athlete.id))) {
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: NOT_APPROVED_ERROR };
    }

    // Only what is still ahead: a day that has passed, or a session already run, stays as it is on
    // the watch. Sending it again deleted the workout the run came from, and the row that says so.
    // What "has passed" goes by the runner's own day; not known, a day that may still be theirs is sent.
    const open = firstOpenDay(today);
    const ran = await ranDeliveries(supabase, athlete.id, weekStartDate, lastStartedDay(today));
    const ranIds = new Set(ran.map((r) => r.id));
    const ahead = plannedWorkouts.filter((w) => {
      const date = planDayKey(weekStartDate, w.dayOfWeek);
      return date >= open && !wasRun(ran, planId, date, planId ? w.workoutKey : deliveryKey);
    });
    // A session that was moved to a later day is not pulled back to its own one when that is over. A failed row is not a
    // session on the watch (as in lib/watch/providers/apple).
    const over = overAtHome(ahead, (d) => planDayKey(weekStartDate, d), israelToday());
    let stays = over.stays([]);
    if (planId && over.keys.length) {
      const { data, error } = await supabase.from('workout_deliveries').select('id, workout_key, workout_date')
        .eq('plan_id', planId).eq('athlete_id', athlete.id).in('workout_key', over.keys).in('status', ['pending', 'success']).not('garmin_workout_id', 'is', null).neq('garmin_workout_id', '');
      if (error && !isMissingColumn(error, 'workout_key')) notRead(error);
      stays = over.stays(data || []);
    }
    const toSend = ahead.filter((w) => !stays.sessions.has(w));
    if (plannedWorkouts.length && !toSend.length && !(planId && removedKeys.length)) {
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: [], nothingSent: true, behind: true };
    }

    const garmin = new GarminClient(athlete.garmin_auth as any);
    usedGarmin = garmin;
    // StoredPaceProfile, not PaceProfile: what comes back here is the club
    // group's `{ marathonGoal, offsetSeconds }`, and calling it a zone table
    // is what used to make the converter throw on a zone-only pace step.
    const paceProfile = (athlete.groups?.pace_profile || {}) as StoredPaceProfile;

    // Ids of the workouts Garmin took, and of the rows recording them. Both
    // are collected as we go so the verification step below can prove the
    // batch landed before any of it is called a success.
    const deliveredWorkoutIds: string[] = [];
    const deliveryRowIds: string[] = [];
    const cleanedDays = new Set<string>();

    // ONE workout per day on a trainee's watch (2026-10-19). A club member who is also an
    // academy trainee gets the club week (and the day sessions) like everyone, and then a
    // personal workout for the same date from their coach: the personal one REPLACES the
    // club's or the day session's on that date — deleted off Garmin, its row removed — and
    // a later club re-send skips that date, because the personal delivery row is the record
    // that the day is the coach's. Which kind this push is comes from the plan row itself.
    const kind = await planKind(supabase, planId, athlete.id);
    // Not read, any of the three: the send fails here, before anything on the watch is touched, and can be sent again.
    const personalDays = kind === 'personal' ? new Set<string>() : await personalDeliveryDays(supabase, athlete.id, weekStartDate, { orThrow: true }).catch(notRead);
    // The day of a race staff wrote for them stays the race's when their coach's week is sent again.
    const raceDays = kind === 'personal' ? await deliveredRaceDays(supabase, athlete.id, weekStartDate, planId) : new Set<string>();
    const kept = (w: ParsedWorkout) => { const d = planDayKey(weekStartDate, w.dayOfWeek); return raceDays.has(d) || (kind !== 'personal' && personalDays.has(d)); };
    const supersededDays = new Set<string>();
    // A session moved onto a day for this runner stays there, unless its own day is sent too.
    const cleared = clearedBy(toSend.filter((w) => !kept(w)), leave);

    // The coach's note goes with a one-day session and a trainee's own week, not with the club's (ConvertOptions.note),
    // nor with a pack's library workout: it has a key only with `pack_send_record`, which is no choice about the note.
    // In a week staff wrote by hand the other days are the club's: only the hand-written day's own note goes.
    const theirs = kind === 'personal' ? await ownNotes(supabase, planId!, weekStartDate) : () => false;
    const note = (w: ParsedWorkout) => theirs(w) || (!planId && !!deliveryKey && !isPackKey(deliveryKey));
    // Built before anything is deleted: one that cannot be built must not leave its day empty.
    // A rest row (no steps) has nothing to build, and a day that is kept or behind is not sent.
    const built = new Map(toSend.filter((w) => hasSteps(w) && !kept(w)).map((w) => [w, convertToGarminWorkout(w, paceProfile, { paceTarget, note: note(w) })]));

    if (planId && removedKeys.length > 0) {
      const { data: gone, error: goneError } = await supabase
        .from('workout_deliveries')
        .select('id, garmin_workout_id, status, error_message')
        .eq('plan_id', planId)
        .eq('athlete_id', athlete.id)
        .in('workout_key', removedKeys)
        // Taking off is not sending: with no zone it stays from Israel's today on.
        .gte('workout_date', today ?? israelToday());
      if (goneError) notRead(goneError);
      for (const old of await onThisAccount(supabase, gone || [])) {
        if (ranIds.has(old.id)) continue;
        touched = true;
        try {
          if (old.garmin_workout_id) await garmin.deleteWorkout(old.garmin_workout_id);
          await supabase.from('workout_deliveries').delete().eq('id', old.id);
        } catch {
          // best-effort: a session that stays on the watch is the old behaviour
        }
      }
    }

    for (const workout of toSend) {
      // Calculate the actual date for this workout
      // Date-string arithmetic (planDayKey): the old local-time setDate on a UTC-midnight Date
      // landed a day early after a DST switch in any non-UTC process (spring week: Saturday → Friday).
      const dateStr = planDayKey(weekStartDate, workout.dayOfWeek);

      // A club week or a day session on a date the coach already made personal, and a coach's
      // week on the day of a race written for them: not sent.
      if (kept(workout)) continue;
      failedOn = dateStr;
      // What this plan put on the watch before, read whole before anything is taken off the day: a read that
      // fails then leaves the day as it was. Not read is not "nothing there": the new one would go beside the old one.
      //
      // Any row carrying a Garmin id is a candidate, not just the confirmed
      // ones: a 'pending' row means the workout WAS created on the account
      // and then something went wrong before we could confirm it, which is
      // exactly the orphan a re-push has to clean up. The empty-string guard
      // is for rows written before createWorkout started throwing —
      // `.not(... 'is', null)` doesn't exclude '', and deleting id '' asks
      // Garmin to delete a workout that was never created.
      const earlier: Array<{ id: string; garmin_workout_id: string; workout_date: string }> = [];
      if ((planId || isPackKey(deliveryKey)) && !(cleanDayOnce && cleanedDays.has(dateStr))) {
        cleanedDays.add(dateStr);
        const mine = supabase
          .from('workout_deliveries')
          .select('id, garmin_workout_id, workout_date, workout_key, status, error_message');
        const { data: prior, error: priorError } = await (planId ? mine.eq('plan_id', planId) : mine.is('plan_id', null).eq('workout_key', deliveryKey!))
          .eq('athlete_id', athlete.id)
          .eq('workout_date', dateStr)
          .not('garmin_workout_id', 'is', null)
          .neq('garmin_workout_id', '');
        if (priorError) notRead(priorError);
        earlier.push(...(await onThisAccount(supabase, prior || [])).filter((old: { id: string; workout_key: string | null }) => !ranIds.has(old.id) && !stays.rows.has(old.id) && cleared(old)));
      }

      // The same session sent earlier on ANOTHER day — a custom week moved it
      // (Wed→Mon) after the club week had gone out. The read above only looks at
      // the day it is going to now, so the Wednesday copy stayed on the watch beside
      // the new Monday one. Found by its key, which a moved session keeps
      // (originalKey, lib/plans/push-selection.ts); this push's own workouts are
      // never touched.
      const moved: typeof earlier = [];
      if (planId && workout.workoutKey) {
        const { data: elsewhere, error: elsewhereError } = await supabase
          .from('workout_deliveries')
          .select('id, garmin_workout_id, workout_date, status, error_message')
          .eq('plan_id', planId)
          .eq('athlete_id', athlete.id)
          .eq('workout_key', workout.workoutKey)
          .neq('workout_date', dateStr)
          .not('garmin_workout_id', 'is', null)
          .neq('garmin_workout_id', '');
        if (elsewhereError) notRead(elsewhereError);
        moved.push(...(await onThisAccount(supabase, elsewhere || [])).filter((old: { id: string; garmin_workout_id: string }) => !ranIds.has(old.id) && !deliveredWorkoutIds.includes(old.garmin_workout_id)));
      }

      // A personal workout: whatever the club or a day session put on this date goes.
      let others: OtherDelivery[] = [];
      if (kind === 'personal' && !supersededDays.has(dateStr)) {
        supersededDays.add(dateStr);
        others = (await otherDeliveries(supabase, athlete.id, dateStr, planId)).filter((old) => !ranIds.has(old.id));
      }
      const takeOthersOff = () => removeOtherDeliveries(supabase, garmin, others, () => { touched = true; },
        async (old) => { if (hasSteps(workout) && old.garmin_workout_id && await garmin.workoutExists(old.garmin_workout_id).catch(() => true)) leftOn.set(old.id, dateStr); });

      // If this athlete already has a workout on Garmin for this exact
      // plan/day (coach edited it after the first push), delete the old
      // one from their account first — otherwise re-pushing just
      // duplicates it on the watch instead of replacing it. Best-effort:
      // a delete failure (already removed, expired auth, etc.) shouldn't
      // block sending the corrected version.
      const takeOff = async (copies: typeof earlier) => {
        for (const old of copies) {
          if (keepUntilSent) { waiting.set(old.id, old); continue; }
          touched = true;
          try {
            await garmin.deleteWorkout(old.garmin_workout_id);
            replacedRowIds.push(old.id);
          } catch (err) {
            // best-effort — proceed to push the new one regardless, and the answer says the old one is still there.
            // Not on a day that became rest (nothing new goes there), nor of a day that has passed.
            if (!neverBeside) {
              const day = String(old.workout_date).slice(0, 10);
              if (!hasSteps(workout) || day < open) continue;
              if (await garmin.workoutExists(old.garmin_workout_id).catch(() => true)) leftOn.set(old.id, day); else replacedRowIds.push(old.id);
              continue;
            }
            await stopUnlessGone(garmin, old.garmin_workout_id, err);
            replacedRowIds.push(old.id);
          }
        }
      };
      if (neverBeside) {
        // A copy that can't be taken off stops the send: the one on another day is tried first, and the club's
        // workout goes last, so this day keeps what it has until the next try.
        await takeOff(moved);
        await takeOff(earlier);
        await takeOthersOff();
      } else {
        await takeOthersOff();
        await takeOff(earlier);
        await takeOff(moved);
      }

      // A rest row has no steps: the day was cleared above, as always, and nothing takes its place.
      const garminWorkout = built.get(workout);
      if (!garminWorkout) continue;
      touched = true;
      creating = true;
      const workoutId = await garmin.createWorkout(garminWorkout);
      creating = false;
      if (keepUntilSent) unproven.push(workoutId);

      // Recorded right away, before it gets its date: when Garmin then refuses the date, the workout stays in the
      // runner's library, and this id is the only way the next send of the day can take it off.
      //
      // As 'pending', not 'success': at this point we know Garmin
      // took the workout and gave us its id, which is worth persisting
      // (it's what the cleanup above needs), but not yet that the batch is
      // on the account. The promotion below is the only thing that writes
      // 'success'.
      let rowId: string | null = null;
      if (planId || deliveryKey) {
        const delivery = {
          plan_id: planId,
          athlete_id: athlete.id,
          workout_date: dateStr,
          workout_data: withTextMark(garminWorkout),
          garmin_workout_id: workoutId,
          // Which published part this is, so an activity Garmin stamps with
          // `workoutId` resolves to an exact plan slot instead of being
          // re-derived from the date — ambiguous on a double day.
          workout_key: planId ? workout.workoutKey || null : deliveryKey!,
          status: 'pending',
        };
        let { data: row, error: rowError } = await supabase
          .from('workout_deliveries')
          .insert(delivery)
          .select('id')
          .single();
        if (isMissingColumn(rowError, 'workout_key')) {
          // Migration 092 not applied yet: record the delivery without it.
          // Exact attribution needs the column, but a push must not fail over
          // a column that only makes matching better.
          const { workout_key: _unmigrated, ...withoutKey } = delivery;
          ({ data: row, error: rowError } = await supabase
            .from('workout_deliveries')
            .insert(withoutKey)
            .select('id')
            .single());
        }
        if (rowError) {
          // No record means that no later send can find this workout, and every try would leave one more in the
          // runner's library. The catch below asks Garmin once to delete this id, the one it has just given us.
          if (!unproven.includes(workoutId)) unproven.push(workoutId);
          throw new Error(`Created on Garmin but could not record the delivery: ${rowError.message}`);
        }
        rowId = row?.id ?? null;
        undated = workoutId;
      }
      // Throws if Garmin says it scheduled a different day than we asked for.
      await garmin.scheduleWorkout(workoutId, dateStr);
      undated = null;
      deliveredWorkoutIds.push(workoutId);
      sentDates.add(dateStr);
      if (rowId) deliveryRowIds.push(rowId);
    }

    // The actual verification: read one of the workouts back off the
    // athlete's Garmin account. Until this passes, "delivered" would just
    // mean "the POSTs didn't throw" — which is what let an empty workout id
    // be reported as a success.
    //
    // The last of the batch rather than every one of them: a whole request
    // can already be ~2 serial Garmin calls per workout per athlete, and one
    // extra GET each is affordable where N more is not. It is also the right
    // one to pick — the failures this catches (auth expiring partway, Garmin
    // rate-limiting or 200-ing without persisting) hit the end of a batch,
    // not the start, and each individual workout id was already checked
    // against Garmin's create response.
    if (deliveredWorkoutIds.length > 0) {
      await garmin.verifyWorkoutOnAccount(deliveredWorkoutIds[deliveredWorkoutIds.length - 1]);
    }

    if (deliveryRowIds.length > 0) {
      const { error: promoteError } = await supabase
        .from('workout_deliveries')
        .update({ status: 'success' })
        .in('id', deliveryRowIds);
      // The workouts are on Garmin but the record says otherwise, so report
      // it: the rows stay 'pending', the coach sees a failure and can
      // re-push, and the cleanup above removes what this attempt created
      // rather than leaving the watch with duplicates.
      if (promoteError) {
        throw new Error(`Verified on Garmin but could not record the delivery: ${promoteError.message}`);
      }
    }

    unproven = [];
    for (const old of waiting.values()) {
      try {
        await garmin.deleteWorkout(old.garmin_workout_id);
        replacedRowIds.push(old.id);
      } catch {
        // Already gone (the runner deleted it) is what was asked for. Else its row stays: it is there beside the new one.
        const there = await garmin.workoutExists(old.garmin_workout_id).catch(() => true);
        if (there) oldStays.add(String(old.workout_date).slice(0, 10)); else replacedRowIds.push(old.id);
      }
    }

    for (const [id, day] of leftOn) if (!replacedRowIds.includes(id)) oldStays.add(day);

    // An earlier attempt at this plan that failed left a summary row (workout_data {}, no Garmin id — the
    // catch below). It carries nothing the cleanup needs, and once its day has gone through it is not
    // true any more: left behind, it kept "נשלחה, לא הגיעה לשעון" and the watches screen's "לשלוח שוב"
    // on a trainee whose week IS on the watch (academy E2E F6, 2026-11-10).
    if (planId) await clearFailureNotes(supabase, athlete.id, planId, weekStartDate, plannedWorkouts);

    // The copies this push replaced are gone from the watch (deleted above), so their rows
    // go too: left at 'success' they were a second "on the watch" for the same plan and day
    // — a coach's corrected resend counted twice (2026-10-19, edit-and-resend). A failed
    // push keeps them, marked failed, below.
    if (replacedRowIds.length > 0) {
      try {
        await supabase.from('workout_deliveries').delete().in('id', replacedRowIds);
      } catch {
        // best-effort: the newer row is the one every reader prefers
      }
    }

    // Every workout of this send is on a day the race keeps: nothing was written, and no caller may say "sent".
    if (raceDays.size && !deliveredWorkoutIds.length && !removedKeys.length && toSend.length && toSend.every(kept)) {
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: [], nothingSent: true };
    }

    // Let the athlete know their watch has new workouts — previously
    // the only way to find out was to happen to check the app or watch;
    // pushing a plan was otherwise completely silent to them.
    //
    // Strictly after the verification above, and that ordering is the point:
    // this notification tells someone to expect training on their watch, so
    // it must not go out on a push we can't confirm Garmin actually has.
    // And only of what was sent: not a day behind, not a rest row, and not a day their own week or their race keeps.
    const running = toSend.filter((w) => hasSteps(w) && !kept(w));
    if (notify && running.length && await mayTellOf(supabase, weekStartDate, athlete.id, 'watch', { today: today ?? israelToday(), news: replacedRowIds.length > 0, plan: { planId, academy: athlete.is_academy } })) {
      try {
        await notifyAthlete({
          athleteId: athlete.id,
          kind: 'plan_pushed',
          // Names the workouts this athlete actually got — their own group's version.
          copy: (locale) => watchSentCopy(locale, running, { ...pushCopy, weekStartDate, today: today ?? israelToday(), updated: replacedRowIds.length > 0 }),
          // An academy member's board on the first day sent, not the club's Program tab,
          // which their nav does not show (launch N22).
          url: planPushedUrl(athlete.is_academy, weekStartDate, running.map((w) => w.dayOfWeek)),
          tag: `plan-push-${planId || weekStartDate}`,
          category: 'program',
        });
      } catch {
        // best-effort — never let a push failure affect the actual delivery result
      }
    }

    return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: deliveredWorkoutIds, sentDates: [...sentDates], ...(oldStays.size ? { oldStays: [...oldStays].sort() } : {}) };
  } catch (error: any) {
    let again = false;
    if (repeatable && planId && garminIsDown(error, creating)) {
      try {
        again = await repeatable();
      } catch {
        again = false;
      }
    }
    // On no day of the runner's calendar: 'pending' would say that the day has its workout. The row keeps the id.
    if (undated) {
      try {
        await supabase.from('workout_deliveries').update({ status: 'failed', error_message: error.message })
          .eq('athlete_id', athlete.id).eq('garmin_workout_id', undated);
      } catch {
        // best-effort: the next send of the day finds it by its id either way
      }
    }
    for (const id of unproven) {
      try {
        await usedGarmin!.deleteWorkout(id);
        await supabase.from('workout_deliveries').delete().eq('athlete_id', athlete.id).eq('garmin_workout_id', id);
      } catch (err) {
        console.error('push-week: a workout of a failed push stayed on the account', err); // its row lets the next send find it
      }
    }
    // A summary row for the athlete's failure, on the day that failed: on the week's Sunday it was hidden behind a
    // Sunday that had arrived, and the day itself had nothing. Any workouts that did reach
    // Garmin before the failure keep their own 'pending' rows — they carry
    // the ids the cleanup needs, and leaving them un-promoted is what stops
    // a half-delivered week from reading as delivered.
    if (planId) {
      await supabase.from('workout_deliveries').insert({
        plan_id: planId,
        athlete_id: athlete.id,
        workout_date: failedOn,
        workout_data: {},
        status: 'failed',
        error_message: error.message,
      });
      if (replacedRowIds.length > 0) {
        try {
          await supabase
            .from('workout_deliveries')
            .update({ status: 'failed', error_message: 'replaced by a push that then failed' })
            .in('id', replacedRowIds);
        } catch {
          // best-effort
        }
      }
    }
    return {
      athleteId: athlete.id,
      athleteName: athlete.name,
      status: 'failed',
      error: error.message || 'Unknown error',
      ...(error instanceof DaysNotRead && !touched ? { notReadOnly: true as const } : {}),
      ...(again ? { again: true as const } : {}),
    };
  } finally {
    if (usedGarmin) await persistRefreshedGarminTokens(supabase, athlete.id, usedGarmin);
  }
}

/**
 * The notes of failed sends that this successful one makes untrue: those of the days it was for, those on the week's
 * start (where every failure was written before), and those of a day the plan has no session on any more.
 * The note of another day stays: that day has still not arrived.
 */
async function clearFailureNotes(supabase: Supa, athleteId: string, planId: string, weekStartDate: string, sent: ParsedWorkout[]): Promise<void> {
  try {
    const { data } = await supabase.from('workout_deliveries').select('id, workout_date, workout_data')
      .eq('plan_id', planId).eq('athlete_id', athleteId).eq('status', 'failed').is('garmin_workout_id', null);
    const notes = ((data || []) as Array<{ id: string; workout_date: string; workout_data: object | null }>)
      .filter((r) => r.workout_data && !Object.keys(r.workout_data).length)
      .map((r) => ({ id: r.id, date: String(r.workout_date).slice(0, 10) }));
    const days = new Set([weekStartDate, ...sent.map((w) => planDayKey(weekStartDate, w.dayOfWeek))]);
    const others = notes.filter((n) => !days.has(n.date));
    let gone: typeof notes = [];
    if (others.length) {
      const { data: plan } = await supabase.from('weekly_plans').select('parsed_workouts').eq('id', planId).maybeSingle();
      const planned = new Set(extractWorkouts(plan?.parsed_workouts).filter(hasSteps).map((w) => planDayKey(weekStartDate, w.dayOfWeek)));
      // Not read, or nothing in it: not known to be gone.
      if (planned.size) gone = others.filter((n) => !planned.has(n.date));
    }
    const ids = [...notes.filter((n) => days.has(n.date)), ...gone].map((n) => n.id);
    if (ids.length) await supabase.from('workout_deliveries').delete().in('id', ids);
  } catch {
    // best-effort: a stale failure line is a display problem, never a delivery one
  }
}

/**
 * Did Garmin itself answer that it is down? Never a timeout, and never a refused connection of the runner's
 * (Garmin answers that with a 500 too, lib/garmin/library-log.ts). While a workout is being created only a
 * 500 or a 503 counts: every other 5xx can come from a server in between, after Garmin took the workout.
 */
function garminIsDown(error: unknown, creating: boolean): boolean {
  const e = error as { message?: string; response?: { status?: number } } | null;
  const message = e?.message || '';
  if (/ClientAuthorization/i.test(message)) return false;
  const status = e?.response?.status ?? Number(/^ERROR: \((\d{3})\)/.exec(message)?.[1]);
  return creating ? status === 500 || status === 503 : status >= 500 && status <= 599;
}

/** After a delete that failed: goes on only if Garmin says the workout is not there, else the send ends with that failure. */
async function stopUnlessGone(garmin: GarminClient, workoutId: string, failure: unknown): Promise<void> {
  if (await garmin.workoutExists(workoutId).catch(() => true)) throw failure;
}

type Supa = ReturnType<typeof createServerClient>;

/**
 * Whose day it is, or what is on it, could not be read: this runner's send fails, and can be tried again. Going on
 * put the club's workout beside or over their own, or answered "sent" for a week that was skipped.
 */
export { DAYS_NOT_READ_ERROR };
class DaysNotRead extends Error {}
const notRead = (cause: unknown): never => { throw new DaysNotRead(DAYS_NOT_READ_ERROR, { cause }); };

/** 'personal' = a trainee's own week (athlete_id is this athlete), 'club' = the group plan, null = none. Throws when not read. */
async function planKind(supabase: Supa, planId: string | null, athleteId: string): Promise<'personal' | 'club' | null> {
  if (!planId) return null;
  const { data, error } = await supabase.from('weekly_plans').select('id, athlete_id').eq('id', planId);
  if (error) notRead(error);
  const row = ((data || []) as Array<{ id?: string; athlete_id?: string | null }>).find((r) => r.id === planId);
  if (!row) return null;
  if (!row.athlete_id) return 'club';
  return row.athlete_id === athleteId ? 'personal' : null;
}

/**
 * Dates this week that belong to the athlete's OWN plan: it was delivered (pending or success), or made a rest day.
 * `orThrow`: a send, or a caller that answers with it before one (lib/coach/chosen-workout).
 */
export async function personalDeliveryDays(supabase: Supa, athleteId: string, weekStartDate: string, opts: { orThrow?: boolean } = {}): Promise<Set<string>> {
  // A rest day of their own week is theirs too, though it left no delivery to say so.
  const out = new Set<string>((await ownRestDays(supabase, [athleteId], weekStartDate, opts)).get(athleteId));
  try {
    const { data: plans, error: plansError } = await supabase.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').eq('athlete_id', athleteId).eq('week_start_date', weekStartDate);
    if (opts.orThrow && plansError) throw plansError;
    let own = ((plans || []) as Array<{ id: string; athlete_id?: string | null; parsed_workouts?: unknown }>).filter((p) => p.athlete_id === athleteId);
    // Someone who left the academy is back on the club's week, also on days their coach had sent.
    // Not known whether they left counts as "still in": one workout too few, never two.
    if (own.some((p) => !isManualPlan(p)) && !(await ownPlanRowsCount(athleteId))) own = own.filter(isManualPlan);
    const ids = own.map((p) => p.id);
    if (!ids.length) return out;
    const { data: rows, error: rowsError } = await supabase.from('workout_deliveries').select('plan_id, workout_date, status').eq('athlete_id', athleteId);
    if (opts.orThrow && rowsError) throw rowsError;
    for (const r of (rows || []) as Array<{ plan_id?: string | null; workout_date: string; status?: string | null }>) {
      if (r.plan_id && ids.includes(r.plan_id) && (r.status === 'success' || r.status === 'pending')) out.add(String(r.workout_date).slice(0, 10));
    }
  } catch (err) {
    if (opts.orThrow) throw err;
    // best-effort: without it a club re-send behaves as it always did
  }
  return out;
}

/** Whose note each workout of a runner's own plan carries: all theirs in a coach's week, only the hand-written days' in one made by hand. Throws when not read. */
async function ownNotes(supabase: Supa, planId: string, weekStartDate: string): Promise<(w: ParsedWorkout) => boolean> {
  const { data, error } = await supabase.from('weekly_plans').select('id, parsed_workouts').eq('id', planId).maybeSingle();
  if (error) notRead(error);
  const plan = data as { parsed_workouts?: unknown } | null;
  if (!isManualPlan(plan)) return () => true;
  // The send gives every workout a new key, so this screen's own key is looked for in the week as it is stored.
  const named = personalDates(plan!, weekStartDate);
  const days = new Set(named.length ? named : extractWorkouts(plan!.parsed_workouts as never).filter((w) => w.workoutKey?.startsWith('personal-')).map((w) => planDayKey(weekStartDate, w.dayOfWeek)));
  return (w) => days.has(planDayKey(weekStartDate, w.dayOfWeek));
}

/** Dates whose race workout, written by staff for this runner, is on the watch (another plan than the one sent now). Throws when not read. */
async function deliveredRaceDays(supabase: Supa, athleteId: string, weekStartDate: string, planId: string | null): Promise<Set<string>> {
  const { data: plans, error: plansError } = await supabase.from('weekly_plans').select('id, athlete_id, parsed_workouts').eq('athlete_id', athleteId).eq('week_start_date', weekStartDate);
  if (plansError) notRead(plansError);
  const races = new Map(((plans || []) as Array<{ id: string; parsed_workouts?: unknown }>).filter((p) => p.id !== planId).map((p) => [p.id, personalDates(p, weekStartDate)]));
  if (![...races.values()].some((d) => d.length)) return new Set();
  const { data: rows, error: rowsError } = await supabase.from('workout_deliveries').select('plan_id, workout_date, status').eq('athlete_id', athleteId)
    .gte('workout_date', weekStartDate).lte('workout_date', planDayKey(weekStartDate, 6));
  if (rowsError) notRead(rowsError);
  return new Set(((rows || []) as Array<{ plan_id?: string | null; workout_date: string; status?: string | null }>)
    .filter((r) => (r.status === 'success' || r.status === 'pending') && r.plan_id && races.get(r.plan_id)?.includes(String(r.workout_date).slice(0, 10)))
    .map((r) => String(r.workout_date).slice(0, 10)));
}

interface OtherDelivery { id: string; plan_id?: string | null; workout_key?: string | null; garmin_workout_id?: string | null; workout_date: string; status?: string | null; error_message?: string | null }

/** The club's or a day session's workout on this date, never a pack's library workout: that one stays beside. Throws when not read: the personal workout would go beside it. */
async function otherDeliveries(supabase: Supa, athleteId: string, dateStr: string, planId: string | null): Promise<OtherDelivery[]> {
  const { data, error } = await supabase.from('workout_deliveries').select('id, plan_id, workout_key, garmin_workout_id, workout_date, status, error_message').eq('athlete_id', athleteId).eq('workout_date', dateStr);
  if (error) notRead(error);
  return (await onThisAccount(supabase, (data || []) as OtherDelivery[])).filter((old) => old.plan_id !== planId && notPackSend(old) && String(old.workout_date).slice(0, 10) === dateStr);
}

/** Off the watch and out of the table. `before`: called when there is one to take off; `stays`: when it could not be. */
async function removeOtherDeliveries(supabase: Supa, garmin: GarminClient, others: OtherDelivery[], before: () => void, stays: (old: OtherDelivery) => Promise<void>): Promise<void> {
  for (const old of others) {
    before();
    try {
      if (old.garmin_workout_id) await garmin.deleteWorkout(old.garmin_workout_id);
      await supabase.from('workout_deliveries').delete().eq('id', old.id);
    } catch {
      // best-effort: the club session stays beside the new one, and the answer says so
      await stays(old);
    }
  }
}
