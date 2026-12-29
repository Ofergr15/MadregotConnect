import { isDeepStrictEqual } from 'util';
import { onThisAccount, withoutAccountMark } from './account-change';
import { GarminClient } from '@/lib/garmin/client';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { withTextMark } from '@/lib/garmin/watch-text';
import { createServerClient } from '@/lib/supabase/server';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { ParsedWorkout } from '@/lib/ai/types';
import { StoredPaceProfile } from '@/lib/garmin/types';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { notifyAthlete, type NotifyAthleteOptions } from '@/lib/push';
import type { CoachLine } from '@/lib/notifications/plan-lines-copy';
import { coachLinesOf, watchSentCopy, type WatchPushContext } from '@/lib/notifications/watch-push-copy';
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
import { heldForAnother, isHeld, ranSessions } from '@/lib/watch/ran-sessions';
import { notePlanDiff, type WatchSender } from '@/lib/watch/plan-diff';
import { mayReceiveWorkouts, NOT_APPROVED_ERROR } from '@/lib/watch/approved';
import { easyHold } from '@/lib/watch/easy-hold';
import { monitorStop } from '@/lib/watch/monitor-only';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { clearedBy, overAtHome } from '@/lib/watch/session-day';
import { isPackKey, notPackSend } from '@/lib/watch/pack-row';
import { clubAfterAcademy } from '@/lib/watch/left-academy';
import { newBeforeOld, REPLACED, REPLACED_LATER } from '@/lib/watch/new-first';
import { shouldTellAthlete } from './delivery-failure';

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
  /** With 'success': days with nothing planned where Garmin still holds the earlier workout (lib/watch/cancelled-off). */
  notRemoved?: string[];
  /** With 'success': days a cancelled workout was taken off (lib/watch/cancelled-off). Never with `nothingSent`. */
  cancelledOff?: string[];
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
  /**
   * With 'success': days where a workout did not go because one of the day was run, and that one was another, or it is not known which
   * it is now. With `watch_ran_by_content` nothing of such a day goes; with `sayHeld`, also a day where only the held one did not.
   */
  ranUnclear?: string[];
  /** With 'success', and `sayHeld: 'keys'`: the keys that did not go although their day is open, because they were already run. */
  heldKeys?: string[];
  /**
   * With 'failed': tried again by itself, and everything this send left is on record. For a sender that gave `repeatable`, Garmin was
   * down; for a try that may not go beside an earlier copy (`neverBeside` with `newFirst`), Garmin would not take that copy off.
   */
  again?: true;
  /** With 'failed': on purpose. The trainee is marked "monitoring only" (lib/watch/monitor-only.ts): nothing was written or deleted, and it is no failure to report. */
  monitorOnly?: true;
  /** With `monitorOnly`: it is not that mark but an easy week staff gave them (lib/watch/easy-hold.ts), so the words of the mark are not theirs. */
  easyWeek?: true;
  /** With 'failed' and `newFirst`: when this send began, or the one it goes on with. Not with `busy`: nothing began. */
  began?: string;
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
  /** Asked right before that message: may it go? Whoever tries a send again by themselves records here that it is about to be said. */
  mayTell?: () => Promise<boolean>;
  /** Item 142: the message is handed over here and not sent: the caller puts it to the owner as one, with everybody's. `updated`: it took the place of a workout they had. `coachLines`: the coach's own words for what this runner got. */
  hand?: (message: NotifyAthleteOptions, updated: boolean, coachLines?: CoachLine[]) => void;
  /** What the push names: the coach's lines from the send sheet and the week's quality days. */
  pushCopy?: WatchPushContext;
  /**
   * Clear a day's earlier workouts once, before its first session, instead of
   * before every session. On a two-a-day the per-session cleanup found the
   * morning run this same push had just created and deleted it off Garmin, so
   * only the evening reached the watch while both rows said success (feedback
   * c2fc7174). Every sender passes true. This push's own workouts are never taken for
   * earlier ones any more, so false would only read the day again before each session,
   * and ask Garmin again to delete what it already took off.
   */
  cleanDayOnce?: boolean;
  /**
   * For a coach's send: a workout left out as already run, which is not the one that was run, is told of (`ranUnclear`). 'keys': also
   * in `heldKeys`, every one that was left out. Neither changes what is sent or taken off.
   */
  sayHeld?: true | 'keys';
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
  /**
   * The caller asked who may be sent to (approved, monitoring only, an easy week) for these very days, holds them, and took earlier copies off since:
   * it is not asked again here, for an answer that is not read now would leave the watch with neither copy.
   */
  mayGo?: true;
  /** The caller already holds these days (withSendLock), for work of its own around the send. */
  lockHeld?: boolean;
  /**
   * An earlier copy goes only after its replacement was created and read back; a push that fails takes
   * its own new ones off again, so the watch stays as it was. (Garmin takes two workouts on one day.)
   */
  keepUntilSent?: boolean;
  /**
   * The new workout first and the earlier one off after, for any send (`watch_new_before_old`), one day at a time: created, read
   * back, and then that day's earlier copy goes. Not given = asked here; a caller whose own work goes by it gives its answer.
   * A push that fails takes its own new one off only where an earlier one stands; a day that is done stays done, and one that had
   * none keeps what it got. After a 429 or no answer of Garmin's nothing more is deleted, except once a new one that has no record. A day never holds more than two copies of a session.
   */
  newFirst?: boolean;
  /**
   * May this runner's week be sent again by itself after a clear 5xx? Asked only then. What was created is on
   * record by then, so the next try can take it off (`again` on the result).
   */
  repeatable?: () => Promise<boolean>;
  /**
   * A try after Garmin was down, by the clock or by a coach's press: an earlier copy that can't be taken off, and that Garmin doesn't say is gone,
   * stops the send before a new one is created beside it. With `newFirst` the new one is created with no date, and gets it
   * only once every earlier copy is off: what can't be taken off stops the send with nothing beside it, and the day as it was.
   */
  neverBeside?: boolean;
  /**
   * A coach's send, whose answer can say that a workout stayed: afterwards, a workout that was cancelled from this week leaves the
   * watch (`watch_cancelled_off`, one account; lib/watch/cancelled-off). `say`: nothing goes, only what is still there is said.
   */
  cancelled?: 'take' | 'say';
  /**
   * Days of the week (0-6) that are the same as in the last version sent to this runner (`watch_changed_days_only`). One of them is left
   * as it is only when the watch is known to hold it, word for word (`heldAsIs`); every other day of `plannedWorkouts` goes, as always.
   */
  unchanged?: ReadonlySet<number>;
  /** With `unchanged`: a day the watch holds with pace alarms, and otherwise word for word, counts as the same though this send has none. */
  orWithAlarms?: boolean;
  /**
   * Only says which days (0-6) this send would write, by our own records: Garmin is not asked, nothing is written, sent or told.
   * Not called when the send would fail before that point, or when a read failed. Called by `daysToSend` alone.
   */
  forecast?: (days: number[]) => void;
  /** Who sends, for the line `watch_plan_diff_log` writes (lib/watch/plan-diff.ts). Changes nothing in the send. */
  from?: WatchSender;
  /**
   * This send is the clock's own next try of one that began at this time (`began` of that one's answer): with `newFirst`, a day that got
   * its workout since then, confirmed and the same word for word, is not done again. An older copy proves nothing: it can be on the
   * account and off its day (the runner took it off the calendar), and a press that stopped before that day was there to put it back.
   */
  since?: string;
}

type EarlierCopy = { id: string; garmin_workout_id: string; workout_date: string; workout_key?: string | null; status?: string | null; error_message?: string | null; created_at?: string | null };


/** Is the copy on a day of the runner's calendar, as far as its row says? Any other failed one never got its date, or is off. */
const standsOnDay = (row: { status?: string | null; error_message?: string | null }) => row.status === 'success' || row.status === 'pending' || (row.status === 'failed' && row.error_message === REPLACED_LATER);
const isOff = (row: { status?: string | null; error_message?: string | null }) => row.status === 'failed' && row.error_message === REPLACED;

/**
 * Takes one earlier copy off the account; throws when Garmin refuses. A REPLACED row's copy is off already, so Garmin is not
 * asked again: what it answers to a second delete is not known, and an error left the row "failed", or said "still there" (C-11).
 */
async function deleteCopy(garmin: GarminClient, row: { garmin_workout_id?: string | null; status?: string | null; error_message?: string | null }): Promise<void> {
  if (!row.garmin_workout_id || isOff(row)) return;
  await garmin.deleteWorkout(row.garmin_workout_id);
}

/** Garmin asked for fewer calls (429), or gave no answer at all: one more delete only makes it worse, or waits out a whole timeout. */
function noMore(error: unknown): boolean {
  const e = error as { message?: string; code?: string; name?: string; response?: { status?: number } } | null;
  const said = e?.message || '';
  const status = e?.response?.status ?? Number(/^ERROR: \((\d{3})\)/.exec(said)?.[1] || /\b(?:status code|http) (\d{3})\b/i.exec(said)?.[1] || 0);
  if (status) return status === 429;
  return e?.name === 'TimeoutError' || /timeout|timed out|ETIMEDOUT|ECONN|EAI_AGAIN|ENOTFOUND|socket hang up|network error/i.test(`${e?.code ?? ''} ${said}`);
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
    : input.cancelled ? afterCancel(input, out.value) : out.value;
}

/** The days (0-6) this send would write to the watch, as far as our own records say. null = not known. Reads only, and holds nothing. */
export async function daysToSend(input: PushWeekInput): Promise<number[] | null> {
  let days: number[] | null = null;
  const r = await send({ ...input, forecast: (d) => { days = d; } });
  return days ?? (r.status === 'success' && r.nothingSent ? [] : null);
}

/** The send is done and its lock is free: what was cancelled from the week goes. The send stays a success whatever happens here. */
async function afterCancel(input: PushWeekInput, sent: PushResult): Promise<PushResult> {
  const { supabase, athlete, weekStartDate, planId, paceTarget, today } = input;
  if (sent.status !== 'success' || !planId) return sent;
  const used: GarminClient[] = [];
  const garmin = async () => {
    // Read again: the send may have refreshed the token.
    const { data, error } = await supabase.from('athletes').select('garmin_auth').eq('id', athlete.id).maybeSingle();
    if (error) throw error;
    if (!data?.garmin_auth) return null;
    used.push(new GarminClient(data.garmin_auth as ConstructorParameters<typeof GarminClient>[0]));
    return used[0];
  };
  try {
    // Only here: it reads the week with watch/changes, which imports this file.
    const { cancelledOff } = await import('@/lib/watch/cancelled-off');
    const { gone, left } = await cancelledOff({ sent: sent.workoutIds ?? [], supabase, garmin, athleteId: athlete.id, paceProfile: (athlete.groups?.pace_profile || {}) as StoredPaceProfile, paceTarget, weekStartDate, planId, today, mode: input.cancelled! });
    if (!gone.length && !left.length) return sent;
    // Something to say, so not "there was nothing to send".
    const { nothingSent: _nothing, behind: _behind, ...rest } = sent;
    return { ...rest, ...(gone.length ? { cancelledOff: gone } : {}), ...(left.length ? { notRemoved: left } : {}) };
  } catch (err) {
    noteSwallowed('push-week.cancelled-off', err);
    return sent;
  } finally {
    if (used[0]) await persistRefreshedGarminTokens(supabase, athlete.id, used[0]);
  }
}

async function send({
  supabase,
  athlete,
  plannedWorkouts: asked,
  weekStartDate,
  planId,
  paceTarget,
  today,
  notify = true,
  hand,
  cleanDayOnce = false,
  sayHeld,
  pushCopy,
  removedKeys = [],
  deliveryKey,
  leave,
  keepUntilSent = false,
  newFirst: newFirstGiven,
  repeatable,
  mayTell,
  neverBeside = false,
  mayGo,
  unchanged,
  orWithAlarms,
  forecast,
  from,
  since,
}: PushWeekInput): Promise<PushResult> {
  // Rows whose Garmin workout this push deleted to replace it. If the push then
  // fails they are marked failed: they'd otherwise stay 'success', and the
  // athlete's card would say a session is on the watch that this push removed.
  const replacedRowIds: string[] = [];
  const began = since ?? new Date().toISOString();
  // Q-188 PR 2: a token refreshed during the push is written back (finally), success or not.
  let usedGarmin: GarminClient | null = null;
  // With `keepUntilSent`: the earlier copies still on the account, and the new ones nothing has proved yet.
  const waiting = new Map<string, EarlierCopy>();
  let unproven: string[] = [];
  // With `newFirst`: what this push created so far; and the waiting copies whose place a new workout takes, so that one
  // Garmin would not delete is said (not on a day that became rest, nor of a day that has passed).
  let made: Array<{ id: string; date: string; key: string | null }> = [];
  const besideNew = new Set<string>();
  // The club's or a day session's workout that a personal one takes the place of, still there.
  let others: OtherDelivery[] = [];
  // Garmin's own answer after which nothing more is deleted (noMore; never an error of the database), and: an earlier copy stopped a try that may not go beside it.
  let stopped: unknown = null;
  let stuck = false;
  let swapped = false;
  let newFirst = newFirstGiven ?? false;
  const sentDates = new Set<string>();
  const oldStays = new Set<string>();
  // The earlier copies Garmin would not delete under a new workout, by delivery row: one can be asked for twice.
  const leftOn = new Map<string, string>();
  // Something was written to the account, or taken off it.
  let touched = false;
  // Asked Garmin to create a workout and has no answer; and one it created and recorded that is on no day yet.
  let creating = false;
  let undated: string | null = null;
  // One it created that is not on record: no later send can find it, so a failure asks once to delete it, whatever Garmin said before.
  let noRow: string | null = null;
  // The day a failure is about: the one being sent, and until then the first one this send is for.
  let plannedWorkouts = asked;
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
    if (!mayGo && !(await mayReceiveWorkouts(supabase, athlete.id))) {
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: NOT_APPROVED_ERROR };
    }
    const stop = mayGo ? null : await monitorStop(supabase, athlete.id, planId);
    if (stop) return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', ...stop };
    // An easy week staff gave them: the pack's workouts do not go. Once they are back, only from the day after.
    const hold = mayGo ? null : await easyHold(supabase, athlete.id, planId);
    if (hold && 'stop' in hold) return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', ...hold.stop };
    if (hold) {
      plannedWorkouts = asked.filter((w) => hold.may(planDayKey(weekStartDate, w.dayOfWeek)));
      if (asked.length && !plannedWorkouts.length) return { athleteId: athlete.id, athleteName: athlete.name, ...(hold.none ? { status: 'failed', ...hold.none } : { status: 'success', workoutIds: [], nothingSent: true, behind: true }) };
    }

    newFirst = newFirstGiven ?? await newBeforeOld(supabase, athlete.id);

    // Only what is still ahead: a day that has passed, or a session already run, stays as it is on
    // the watch. Sending it again deleted the workout the run came from, and the row that says so.
    // What "has passed" goes by the runner's own day; not known, a day that may still be theirs is sent.
    const open = firstOpenDay(today);
    const ran = await ranDeliveries(supabase, athlete.id, weekStartDate, lastStartedDay(today));
    const ranIds = new Set(ran.map((r) => r.id));
    // By what was run and not by its place on the day alone (`watch_ran_by_content`); null = by key, as before.
    const byContent = await ranSessions({ db: supabase, athleteId: athlete.id, planId, workouts: plannedWorkouts, dateOf: (d) => planDayKey(weekStartDate, d), ran, paceProfile: (athlete.groups?.pace_profile || {}) as StoredPaceProfile, removedKeys }).catch(notRead);
    const unclear: Pick<PushResult, 'ranUnclear'> = byContent?.unclear.size ? { ranUnclear: [...byContent.unclear].filter((d) => d >= open).sort() } : {};
    const ahead = plannedWorkouts.filter((w) => {
      const date = planDayKey(weekStartDate, w.dayOfWeek);
      if (byContent) return date >= open && !isHeld(byContent, w, date);
      return date >= open && !wasRun(ran, planId, date, planId ? w.workoutKey : deliveryKey);
    });
    const held = sayHeld ? plannedWorkouts.filter((w) => planDayKey(weekStartDate, w.dayOfWeek) >= open && !ahead.includes(w)) : [];
    const heldKeys = sayHeld === 'keys' ? held.flatMap((w) => w.workoutKey ?? []) : [];
    // Only said: when it can't be read, the send goes on as it was and says nothing.
    const other = held.length ? await heldForAnother({ db: supabase, planId, held, dateOf: (d) => planDayKey(weekStartDate, d), ran, keyOf: (w) => (planId ? w.workoutKey : deliveryKey), paceProfile: (athlete.groups?.pace_profile || {}) as StoredPaceProfile })
      .catch((err) => { noteSwallowed('push-week.held', err); return []; }) : [];
    if (other.length) unclear.ranUnclear = [...new Set([...(unclear.ranUnclear ?? []), ...other])].sort();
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
    let toSend = ahead.filter((w) => !stays.sessions.has(w));
    if (plannedWorkouts.length && !toSend.length && !(planId && removedKeys.length)) {
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: [], nothingSent: true, behind: true, ...unclear };
    }

    const garmin = new GarminClient(athlete.garmin_auth as any);
    if (!forecast) usedGarmin = garmin;
    /** A call to Garmin: the only errors that say whether it still answers. */
    const ask = async <R>(call: Promise<R>): Promise<R> => {
      try { return await call; } catch (err) { if (newFirst && noMore(err)) stopped = err; throw err; }
    };
    /** One copy off the account; throws when it is not, or when nothing more may be deleted. */
    const remove = async (row: Parameters<typeof deleteCopy>[1]) => {
      if (stopped && row.garmin_workout_id && !isOff(row)) throw stopped;
      await ask(deleteCopy(garmin, row));
    };
    /** After a delete that failed. Not asked once Garmin wants no more calls: then it counts as there. */
    const isThere = async (workoutId: string) => !!stopped || garmin.workoutExists(workoutId).catch(() => true);
    // StoredPaceProfile, not PaceProfile: what comes back here is the club
    // group's `{ marathonGoal, offsetSeconds }`, and calling it a zone table
    // is what used to make the converter throw on a zone-only pace step.
    const paceProfile = (athlete.groups?.pace_profile || {}) as StoredPaceProfile;

    // Ids of the workouts Garmin took, and of the rows recording them. Both
    // are collected as we go so the verification step below can prove the
    // batch landed before any of it is called a success.
    const deliveredWorkoutIds: string[] = [];
    const deliveryRowIds: string[] = [];
    // What this push created and gave its day. Not one it found there: that says nothing about the runner's calendar.
    const onDay: Array<{ id: string; date: string }> = [];
    const cleanedDays = new Set<string>();

    // ONE workout per day on a trainee's watch (2026-10-19). A club member who is also an
    // academy trainee gets the club week (and the day sessions) like everyone, and then a
    // personal workout for the same date from their coach: the personal one REPLACES the
    // club's or the day session's on that date — deleted off Garmin, its row removed — and
    // a later club re-send skips that date, because the personal delivery row is the record
    // that the day is the coach's. Which kind this push is comes from the plan row itself.
    const kind = await planKind(supabase, planId, athlete.id);
    // Not read, any of the three: the send fails here, before anything on the watch is touched, and can be sent again.
    let leftAcademy = false;
    const personalDays = kind === 'personal' ? new Set<string>() : await personalDeliveryDays(supabase, athlete.id, weekStartDate, { orThrow: true, onLeft: () => { leftAcademy = true; } }).catch(notRead);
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
    const whole = toSend;
    // Only here: whose day it is, what was run and what may be cleared were worked out of the whole week above, as always.
    if (unchanged?.size && planId) {
      const asIs = await heldAsIs({ supabase, garmin: forecast ? null : garmin, athleteId: athlete.id, planId, weekStartDate, days: [...unchanged].filter((d) => toSend.some((w) => w.dayOfWeek === d)), built, ...(orWithAlarms && !paceTarget ? { alarmed: new Map([...built.keys()].map((w) => [w, convertToGarminWorkout(w, paceProfile, { paceTarget: true, note: note(w) })])) } : {}), isKept: (d) => toSend.every((w) => w.dayOfWeek !== d || kept(w)) });
      toSend = toSend.filter((w) => !asIs.has(w.dayOfWeek));
    }
    if (forecast) {
      forecast([...new Set([...built.keys()].filter((w) => toSend.includes(w)).map((w) => w.dayOfWeek))].sort());
      return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: [] };
    }
    // Exactly what goes from here on, against the plan as it is now. Only written down, never waited for.
    notePlanDiff({ supabase, athleteId: athlete.id, planId, weekStartDate, workouts: [...built.keys()].filter((w) => toSend.includes(w)), paceProfile, paceTarget, from });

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
          await remove(old);
          await supabase.from('workout_deliveries').delete().eq('id', old.id);
        } catch {
          // best-effort: a session that stays on the watch is the old behaviour
        }
      }
    }

    // With `newFirst` alone each day is finished by itself (`keepUntilSent` is a promise about the whole send).
    const byDay = newFirst && !keepUntilSent;
    const verified = new Set<string>();
    const verify = async (id: string) => { if (!verified.has(id)) { await ask(garmin.verifyWorkoutOnAccount(id)); verified.add(id); } };
    const promote = async () => {
      if (!deliveryRowIds.length) return;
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
      deliveryRowIds.length = 0;
    };
    /** The earlier copies whose new ones are there and on record. */
    const takeWaitingOff = async () => {
      for (const old of [...waiting.values()]) {
        touched = true;
        try {
          await remove(old);
          replacedRowIds.push(old.id);
        } catch (err) {
          // Already gone (the runner deleted it) is what was asked for. Else its row stays: it is there beside the new one.
          if (!(await isThere(old.garmin_workout_id))) replacedRowIds.push(old.id);
          else if (newFirst && neverBeside) {
            failedOn = String(old.workout_date).slice(0, 10);
            stuck = true;
            throw err;
          } else if (besideNew.has(old.id)) oldStays.add(String(old.workout_date).slice(0, 10));
        }
        waiting.delete(old.id);
      }
    };
    /** What was sent so far is there: read back and recorded, and then the copies it takes the place of go. */
    const finish = async () => {
      // Nothing to take off: read back at the end, as always. Not for a try that took it off already: the next one has to know this day is done.
      if (!waiting.size && !others.length && !(neverBeside && deliveryRowIds.length)) return;
      for (const m of made) await verify(m.id);
      if (neverBeside && deliveryRowIds.length) await verify(deliveredWorkoutIds[deliveredWorkoutIds.length - 1]);
      await promote();
      made = [];
      await takeWaitingOff();
      const theirs = others;
      others = [];
      await takeOthers(theirs);
      // The day is done, whatever comes after it: these rows are of no failure.
      if (replacedRowIds.length) {
        swapped = true;
        const { error } = await supabase.from('workout_deliveries').delete().in('id', replacedRowIds);
        if (!error) replacedRowIds.length = 0;
      }
    };
    const takeOthers = (rows: OtherDelivery[]) => removeOtherDeliveries(supabase, remove, rows, () => { touched = true; },
      async (old) => { const at = String(old.workout_date).slice(0, 10); if (sentDates.has(at) && old.garmin_workout_id && await isThere(old.garmin_workout_id)) leftOn.set(old.id, at); });

    const sentKeys = new Set<string | null>(planId ? [...built.keys()].map((w) => w.workoutKey || null) : [deliveryKey ?? null]);
    const inOrder = byDay ? [...toSend].sort((a, b) => a.dayOfWeek - b.dayOfWeek) : toSend;
    for (const [i, workout] of inOrder.entries()) {
      // Calculate the actual date for this workout
      // Date-string arithmetic (planDayKey): the old local-time setDate on a UTC-midnight Date
      // landed a day early after a DST switch in any non-UTC process (spring week: Saturday → Friday).
      const dateStr = planDayKey(weekStartDate, workout.dayOfWeek);

      // A club week or a day session on a date the coach already made personal, and a coach's
      // week on the day of a race written for them: not sent.
      if (kept(workout)) continue;
      failedOn = dateStr;
      if (byDay && i > 0 && inOrder[i - 1].dayOfWeek !== workout.dayOfWeek) {
        // A copy of a session, or of a day, that is still to come waits for it: two days that change places are finished together.
        const later = inOrder.slice(i).filter((w) => !kept(w));
        const laterKeys = new Set(later.map((w) => w.workoutKey || null)), laterDates = new Set(later.map((w) => planDayKey(weekStartDate, w.dayOfWeek)));
        if (![...waiting.values()].some((old) => (old.workout_key && laterKeys.has(old.workout_key)) || laterDates.has(String(old.workout_date).slice(0, 10)))) await finish();
      }
      // Garmin takes no more: the days still to come keep what they have, and the send can be tried again.
      if (stopped) throw stopped;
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
      const earlier: EarlierCopy[] = [];
      if ((planId || isPackKey(deliveryKey) || (newFirst && deliveryKey)) && !(cleanDayOnce && cleanedDays.has(dateStr))) {
        cleanedDays.add(dateStr);
        const mine = supabase
          .from('workout_deliveries')
          .select('id, garmin_workout_id, workout_date, workout_key, status, error_message, created_at');
        const { data: prior, error: priorError } = await (planId ? mine.eq('plan_id', planId) : mine.is('plan_id', null).eq('workout_key', deliveryKey!))
          .eq('athlete_id', athlete.id)
          .eq('workout_date', dateStr)
          .not('garmin_workout_id', 'is', null)
          .neq('garmin_workout_id', '');
        if (priorError) notRead(priorError);
        earlier.push(...(await onThisAccount(supabase, prior || [])).filter((old: { id: string; garmin_workout_id: string; workout_key: string | null }) => !ranIds.has(old.id) && !deliveredWorkoutIds.includes(old.garmin_workout_id) && !stays.rows.has(old.id) && cleared(old)));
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
          .select('id, garmin_workout_id, workout_date, status, error_message, created_at')
          .eq('plan_id', planId)
          .eq('athlete_id', athlete.id)
          .eq('workout_key', workout.workoutKey)
          .neq('workout_date', dateStr)
          .not('garmin_workout_id', 'is', null)
          .neq('garmin_workout_id', '');
        if (elsewhereError) notRead(elsewhereError);
        moved.push(...(await onThisAccount(supabase, elsewhere || [])).filter((old: { id: string; garmin_workout_id: string }) => !ranIds.has(old.id) && !deliveredWorkoutIds.includes(old.garmin_workout_id)).map((old: EarlierCopy) => ({ ...old, workout_key: workout.workoutKey })));
      }

      // A personal workout: whatever the club or a day session put on this date goes.
      let ofTheDay: OtherDelivery[] = [];
      if (kind === 'personal' && !supersededDays.has(dateStr)) {
        supersededDays.add(dateStr);
        ofTheDay = (await otherDeliveries(supabase, athlete.id, dateStr, planId)).filter((old) => !ranIds.has(old.id));
        if (byDay) others.push(...ofTheDay);
      }
      const takeOthersOff = () => removeOtherDeliveries(supabase, remove, ofTheDay, () => { touched = true; },
        async (old) => { if (hasSteps(workout) && old.garmin_workout_id && await isThere(old.garmin_workout_id)) leftOn.set(old.id, dateStr); });

      // If this athlete already has a workout on Garmin for this exact
      // plan/day (coach edited it after the first push), delete the old
      // one from their account first — otherwise re-pushing just
      // duplicates it on the watch instead of replacing it. Best-effort:
      // a delete failure (already removed, expired auth, etc.) shouldn't
      // block sending the corrected version.
      const takeOff = async (copies: typeof earlier) => {
        for (const old of copies) {
          if (keepUntilSent || newFirst) {
            waiting.set(old.id, old);
            if (keepUntilSent || (hasSteps(workout) && String(old.workout_date).slice(0, 10) >= open)) besideNew.add(old.id);
            continue;
          }
          touched = true;
          try {
            await remove(old);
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
        // With `byDay`: before the new one gets its date, below, so still last.
        if (!byDay) await takeOthersOff();
      } else {
        // With `byDay`: once the personal one is there (finish).
        if (!byDay) await takeOthersOff();
        await takeOff(earlier);
        await takeOff(moved);
      }

      // A rest row has no steps: the day was cleared above, as always, and nothing takes its place.
      const garminWorkout = built.get(workout);
      if (!garminWorkout) continue;
      const key = planId ? workout.workoutKey || null : deliveryKey ?? null;
      // A send before put this very workout there: only an older one it could not take off is left to do, or, for the clock's next try of the same send, nothing.
      const there = newFirst && key ? await alreadyThere(supabase, garmin, [...waiting.values()].filter((r) => r.workout_key === key), dateStr, withTextMark(garminWorkout), since) : null;
      if (there) {
        waiting.delete(there.id);
        verified.add(there.garmin_workout_id);
        deliveredWorkoutIds.push(there.garmin_workout_id);
        sentDates.add(dateStr);
        continue;
      }
      const inTheWay = newFirst ? [...waiting.values()].filter((old) => old.workout_key === key
        || (String(old.workout_date).slice(0, 10) === dateStr && !sentKeys.has(old.workout_key ?? null))) : [];
      const clear = async (copies: EarlierCopy[]) => {
        for (const old of copies) {
          touched = true;
          try { await remove(old); } catch (err) { if (await isThere(old.garmin_workout_id)) { stuck = true; throw err; } }
          replacedRowIds.push(old.id);
          waiting.delete(old.id);
        }
      };
      // More than one copy of a session, or one with no date: what an earlier try could not take off. It goes before anything is
      // created, or every send would leave one more; the newest that stands on its day waits for the new one.
      const newest = new Map<string | null, EarlierCopy>();
      for (const old of inTheWay.filter(standsOnDay)) {
        const best = newest.get(old.workout_key ?? null);
        const rank = (x: EarlierCopy) => `${x.status === 'success' ? 1 : 0}${x.created_at ?? ''}`;
        if (!best || rank(old) > rank(best)) newest.set(old.workout_key ?? null, old);
      }
      await clear(inTheWay.filter((old) => !isOff(old) && newest.get(old.workout_key ?? null) !== old));
      touched = true;
      creating = true;
      const workoutId = await ask(garmin.createWorkout(garminWorkout));
      creating = false;
      noRow = workoutId;
      if (keepUntilSent) unproven.push(workoutId);
      else if (newFirst) made.push({ id: workoutId, date: dateStr, key });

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
        noRow = null;
      }
      if (newFirst && neverBeside) {
        await clear(inTheWay.filter((old) => waiting.has(old.id)));
        const mine = others.filter((old) => String(old.workout_date).slice(0, 10) === dateStr);
        others = others.filter((old) => !mine.includes(old));
        await removeOtherDeliveries(supabase, remove, mine, () => { touched = true; }, async (old) => { if (old.garmin_workout_id && await isThere(old.garmin_workout_id)) leftOn.set(old.id, dateStr); });
      }
      // Throws if Garmin says it scheduled a different day than we asked for.
      await ask(garmin.scheduleWorkout(workoutId, dateStr));
      undated = null;
      noRow = null;
      // Its earlier copies are off: it is all that session has, whatever happens to the next one.
      if (newFirst && neverBeside) made = [];
      deliveredWorkoutIds.push(workoutId);
      onDay.push({ id: workoutId, date: dateStr });
      sentDates.add(dateStr);
      if (rowId) deliveryRowIds.push(rowId);
    }
    if (byDay) await finish();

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
    if (deliveredWorkoutIds.length > 0) await verify(deliveredWorkoutIds[deliveredWorkoutIds.length - 1]);
    await promote();

    unproven = [];
    made = [];
    await takeWaitingOff();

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

    // The club's week is there and on record. Somebody who left the academy may still have their old coach's workout beside it:
    // for one named account that one goes now. It changes nothing in this answer. Not once Garmin wants no more calls.
    if (kind === 'club' && planId && leftAcademy && !stopped) await clubAfterAcademy({ supabase, garmin, athleteId: athlete.id, weekStartDate, planId, sent: onDay, today });

    // Every workout of this send is on a day the race keeps: nothing was written, and no caller may say "sent". Of the whole week: days left as
    // they are because the watch holds them (`unchanged`) are no race's, and that send had nothing new.
    if (raceDays.size && !deliveredWorkoutIds.length && !removedKeys.length && whole.length && whole.every(kept)) {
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
    const updated = swapped || replacedRowIds.length > 0;
    const message = (): NotifyAthleteOptions => ({
      athleteId: athlete.id,
      kind: 'plan_pushed',
      // Names the workouts this athlete actually got — their own group's version.
      copy: (locale) => watchSentCopy(locale, running, { ...pushCopy, weekStartDate, today: today ?? israelToday(), updated }),
      // An academy member's board on the first day sent, not the club's Program tab,
      // which their nav does not show (launch N22).
      url: planPushedUrl(athlete.is_academy, weekStartDate, running.map((w) => w.dayOfWeek)),
      tag: `plan-push-${planId || weekStartDate}`,
      category: 'program',
    });
    if (hand && running.length) hand(message(), updated, coachLinesOf(running, pushCopy?.lines));
    else if (notify && running.length && await mayTellOf(supabase, weekStartDate, athlete.id, 'watch', { today: today ?? israelToday(), news: updated, plan: { planId, academy: athlete.is_academy } }) && (!mayTell || await mayTell())) {
      try {
        await notifyAthlete(message());
      } catch {
        // best-effort — never let a push failure affect the actual delivery result
      }
    }

    return { athleteId: athlete.id, athleteName: athlete.name, status: 'success', workoutIds: deliveredWorkoutIds, sentDates: [...sentDates], ...(oldStays.size ? { oldStays: [...oldStays].sort() } : {}), ...unclear, ...(heldKeys.length ? { heldKeys } : {}) };
  } catch (error: any) {
    if (forecast) return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: error?.message || 'Unknown error' };
    // An earlier copy stands in the way of a try that may not go beside it: tried again, as often as the caller allows. Not when the
    // runner has to connect Garmin again.
    let again: boolean = newFirst && neverBeside && stuck && !shouldTellAthlete(error?.message);
    if (!again && repeatable && planId && garminIsDown(error, creating)) {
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
    // The earlier copy is still there: the new one beside it goes, and the day is as it was before the send. Where the
    // earlier one has no date, or the runner took it off, the new one stays: it is all the day has.
    if (usedGarmin && !stopped) {
      const back = await besideEarlier(usedGarmin, made.filter((m) => !unproven.includes(m.id)), [...waiting.values(), ...others.map((o) => ({ ...o, workout_key: null, garmin_workout_id: o.garmin_workout_id ?? '' }))]);
      unproven.push(...back.ids);
      if (back.noAnswer) stopped = error;
    }
    if (newFirst && noRow && !unproven.includes(noRow)) unproven.unshift(noRow);
    for (const id of unproven) {
      try {
        if (stopped && id !== noRow) throw stopped;
        await usedGarmin!.deleteWorkout(id);
        await supabase.from('workout_deliveries').delete().eq('athlete_id', athlete.id).eq('garmin_workout_id', id);
      } catch (err) {
        if (newFirst && noMore(err)) stopped = err;
        console.error('push-week: a workout of a failed push stayed on the account', errorCode(err)); // its row lets the next send find it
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
            .update({ status: 'failed', error_message: REPLACED })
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
      ...(newFirst ? { began } : {}),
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
export async function planKind(supabase: Supa, planId: string | null, athleteId: string): Promise<'personal' | 'club' | null> {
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
 * `onLeft`: called when they have an academy week here and are not in the academy any more.
 * `live`: for the iPhone's queue, where a replaced workout keeps its row: that row holds no day.
 */
export async function personalDeliveryDays(supabase: Supa, athleteId: string, weekStartDate: string, opts: { orThrow?: boolean; onLeft?: () => void; live?: boolean } = {}): Promise<Set<string>> {
  // A rest day of their own week is theirs too, though it left no delivery to say so.
  const out = new Set<string>((await ownRestDays(supabase, [athleteId], weekStartDate, opts)).get(athleteId));
  try {
    const { data: plans, error: plansError } = await supabase.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').eq('athlete_id', athleteId).eq('week_start_date', weekStartDate);
    if (opts.orThrow && plansError) throw plansError;
    let own = ((plans || []) as Array<{ id: string; athlete_id?: string | null; parsed_workouts?: unknown }>).filter((p) => p.athlete_id === athleteId);
    // Someone who left the academy is back on the club's week, also on days their coach had sent.
    // Not known whether they left counts as "still in": one workout too few, never two.
    if (own.some((p) => !isManualPlan(p)) && !(await ownPlanRowsCount(athleteId))) {
      own = own.filter(isManualPlan);
      opts.onLeft?.();
    }
    const ids = own.map((p) => p.id);
    if (!ids.length) return out;
    const read = supabase.from('workout_deliveries').select('plan_id, workout_date, status').eq('athlete_id', athleteId);
    const { data: rows, error: rowsError } = await (opts.live ? read.is('superseded_at', null) : read);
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

/** Dates whose race workout, written by staff for this runner, is on the watch (another plan than the one sent now). Throws when not read. `live`: as above. */
export async function deliveredRaceDays(supabase: Supa, athleteId: string, weekStartDate: string, planId: string | null, opts: { live?: boolean } = {}): Promise<Set<string>> {
  const { data: plans, error: plansError } = await supabase.from('weekly_plans').select('id, athlete_id, parsed_workouts').eq('athlete_id', athleteId).eq('week_start_date', weekStartDate);
  if (plansError) notRead(plansError);
  const races = new Map(((plans || []) as Array<{ id: string; parsed_workouts?: unknown }>).filter((p) => p.id !== planId).map((p) => [p.id, personalDates(p, weekStartDate)]));
  if (![...races.values()].some((d) => d.length)) return new Set();
  const read = supabase.from('workout_deliveries').select('plan_id, workout_date, status').eq('athlete_id', athleteId)
    .gte('workout_date', weekStartDate).lte('workout_date', planDayKey(weekStartDate, 6));
  const { data: rows, error: rowsError } = await (opts.live ? read.is('superseded_at', null) : read);
  if (rowsError) notRead(rowsError);
  return new Set(((rows || []) as Array<{ plan_id?: string | null; workout_date: string; status?: string | null }>)
    .filter((r) => (r.status === 'success' || r.status === 'pending') && r.plan_id && races.get(r.plan_id)?.includes(String(r.workout_date).slice(0, 10)))
    .map((r) => String(r.workout_date).slice(0, 10)));
}

/**
 * Of two or more copies of one session on the account: the confirmed one that is, word for word, what would be created now. For
 * the clock's next try also of a single one that was recorded `since` the send began: what a try before finished is not done again.
 * Null when there is none, when a newer copy is there (a send of the same workout that did not end: the day is not known to be right), when Garmin doesn't have it any more, or when any of it could not be read: then a new one is created.
 */
async function alreadyThere(supabase: Supa, garmin: GarminClient, copies: EarlierCopy[], dateStr: string, now: object, since: string | undefined): Promise<EarlierCopy | null> {
  const sure = copies.filter((r) => r.status === 'success' && String(r.workout_date).slice(0, 10) === dateStr).sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  const here = copies.filter((r) => !isOff(r));
  if (!sure.length || (here.length < 2 && !(since && Date.parse(sure[0].created_at ?? '') >= Date.parse(since)))) return null;
  try {
    const { data, error } = await supabase.from('workout_deliveries').select('id, workout_data').in('id', sure.map((r) => r.id));
    if (error) return null;
    const wanted = JSON.parse(JSON.stringify(now));
    const same = new Set(((data || []) as Array<{ id: string; workout_data: unknown }>).filter((r) => isDeepStrictEqual(JSON.parse(JSON.stringify(r.workout_data)), wanted)).map((r) => r.id));
    const found = sure.find((r) => same.has(r.id));
    if (found && here.some((r) => Date.parse(r.created_at ?? '') > Date.parse(found.created_at ?? ''))) return null;
    return found && (await garmin.workoutExists(found.garmin_workout_id)) ? found : null;
  } catch {
    return null;
  }
}

/**
 * Of `days`, those the watch holds exactly as they would be sent now: each workout once on that day, confirmed, the same word for word, with
 * its paces and alarms, on no other day too, with nothing beside it that a send would take off, and Garmin has it: on that day of the
 * runner's calendar (taken off there it can still be in their library), and in the library. The calendar is asked once for each
 * month of the week, two at most; one that is not read sends its own days alone. A day this send
 * leaves alone anyway (`isKept`) is one of them. `garmin` null = Garmin is not asked (a forecast). Anything else, or anything not read = the day is sent, as always. Reads only.
 */
async function heldAsIs(o: { supabase: Supa; garmin: GarminClient | null; athleteId: string; planId: string; weekStartDate: string; days: number[]; built: Map<ParsedWorkout, object>; /** The same with pace alarms, when that is the same too. */ alarmed?: Map<ParsedWorkout, object>; isKept: (day: number) => boolean }): Promise<Set<number>> {
  const out = new Set<number>(o.days.filter(o.isKept));
  const days = o.days.filter((d) => !out.has(d));
  if (!days.length) return out;
  try {
    const { data, error } = await o.supabase.from('workout_deliveries').select('id, plan_id, workout_key, workout_date, workout_data, garmin_workout_id, status, error_message')
      .eq('athlete_id', o.athleteId).gte('workout_date', o.weekStartDate).lte('workout_date', planDayKey(o.weekStartDate, 6))
      .not('garmin_workout_id', 'is', null).neq('garmin_workout_id', '');
    if (error) throw error;
    const rows = ((data || []) as Array<OtherDelivery & { workout_data: unknown }>).filter((r) => !isOff(r) && (r.plan_id === o.planId || givesWay(r, o.planId)));
    const plain = (v: unknown) => JSON.parse(JSON.stringify(withoutAccountMark(v) ?? null)) as unknown;
    const months = new Map<string, Set<string>>();
    const calendarOf = async (garmin: GarminClient, date: string) => {
      const month = date.slice(0, 7);
      let read = months.get(month);
      if (!read) {
        const entries = await garmin.workoutsInMonthOf(date).catch((err) => { noteSwallowed('push-week.unchanged-calendar', err); return []; });
        months.set(month, read = new Set(entries.map((e) => `${e.date} ${e.workoutId}`)));
      }
      return read;
    };
    for (const d of days) {
      const date = planDayKey(o.weekStartDate, d);
      const there = rows.filter((r) => String(r.workout_date).slice(0, 10) === date);
      const due = [...o.built].filter(([w]) => w.dayOfWeek === d);
      if (there.length !== due.length) continue;
      const mine = due.map(([w, now]) => {
        const same = rows.filter((r) => r.plan_id === o.planId && !!w.workoutKey && r.workout_key === w.workoutKey);
        return same.length === 1 && there.includes(same[0]) && same[0].status === 'success' && [now, o.alarmed?.get(w)].some((x) => !!x && isDeepStrictEqual(plain(same[0].workout_data), plain(x))) ? same[0] : null;
      });
      if (new Set(mine).size !== due.length || mine.includes(null)) continue;
      let has = true;
      if (o.garmin && mine.length) {
        const calendar = await calendarOf(o.garmin, date);
        for (const r of mine) has = has && calendar.has(`${date} ${r!.garmin_workout_id}`) && await o.garmin.workoutExists(r!.garmin_workout_id!);
      }
      if (has) out.add(d);
    }
  } catch (err) {
    noteSwallowed('push-week.unchanged', err);
  }
  return out;
}

/** Of the workouts a failed push created (`made`), those whose earlier copy still stands. When Garmin does not answer it counts as standing, and is not asked again. */
async function besideEarlier(garmin: GarminClient, made: Array<{ id: string; date: string; key: string | null }>, waiting: EarlierCopy[]): Promise<{ ids: string[]; noAnswer: boolean }> {
  const ids: string[] = [];
  let answers = true, noAnswer = false;
  for (const m of made) {
    for (const old of waiting) {
      if (!standsOnDay(old) || !old.garmin_workout_id) continue;
      if (String(old.workout_date).slice(0, 10) !== m.date && !(m.key && old.workout_key === m.key)) continue;
      const there = answers ? await garmin.workoutExists(old.garmin_workout_id).catch((err) => { noAnswer ||= noMore(err); return null; }) : null;
      if (there === null) answers = false;
      if (there !== false) { ids.push(m.id); break; }
    }
  }
  return { ids, noAnswer };
}

interface OtherDelivery { id: string; plan_id?: string | null; workout_key?: string | null; garmin_workout_id?: string | null; workout_date: string; status?: string | null; error_message?: string | null }

/** What a runner's own workout takes the place of on its date: the club's or a day session's, never a pack's library workout. */
export const givesWay = (old: { plan_id?: string | null; workout_key?: string | null }, planId: string | null): boolean => old.plan_id !== planId && notPackSend(old);

/** The club's or a day session's workout on this date, never a pack's library workout: that one stays beside. Throws when not read: the personal workout would go beside it. */
async function otherDeliveries(supabase: Supa, athleteId: string, dateStr: string, planId: string | null): Promise<OtherDelivery[]> {
  const { data, error } = await supabase.from('workout_deliveries').select('id, plan_id, workout_key, garmin_workout_id, workout_date, status, error_message').eq('athlete_id', athleteId).eq('workout_date', dateStr);
  if (error) notRead(error);
  return (await onThisAccount(supabase, (data || []) as OtherDelivery[])).filter((old) => givesWay(old, planId) && String(old.workout_date).slice(0, 10) === dateStr);
}

/** Off the watch and out of the table. `before`: called when there is one to take off; `stays`: when it could not be. */
async function removeOtherDeliveries(supabase: Supa, remove: (row: OtherDelivery) => Promise<void>, others: OtherDelivery[], before: () => void, stays: (old: OtherDelivery) => Promise<void>): Promise<void> {
  for (const old of others) {
    before();
    try {
      await remove(old);
      await supabase.from('workout_deliveries').delete().eq('id', old.id);
    } catch {
      // best-effort: the club session stays beside the new one, and the answer says so
      await stays(old);
    }
  }
}
