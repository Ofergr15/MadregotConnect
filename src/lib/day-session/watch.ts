import { changeOn, onThisAccount } from '@/lib/garmin/account-change';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { createServerClient } from '@/lib/supabase/server';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';
import { withDayNote } from './workout';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { packKeyReader, packReaders } from '@/lib/plans/pack-key';
import { GarminClient } from '@/lib/garmin/client';
import { personalDeliveryDays, pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { notifyAthlete } from '@/lib/push';
import { watchMessageHeld, type HeldNote } from '@/lib/notifications/send-approval';
import type { Handed } from '@/lib/watch/group-message';
import { daySessionWatchCopy, watchSyncCopy } from '@/lib/notifications/catalog';
import { appleCandidates, deliverWeek, resolveWatchProvider } from '@/lib/watch';
import { SEND_RUNNING_ERROR, withSendLock } from '@/lib/watch/send-lock';
import { approvedForWatch, mayReceiveWorkouts, NOT_APPROVED_ERROR } from '@/lib/watch/approved';
import { clubSendStop, noClubOn } from '@/lib/watch/easy-hold';
import { markStops, monitorOnlyOf } from '@/lib/watch/monitor-only';
import { ranDeliveries } from '@/lib/watch/ran';
import { newBeforeOld, REPLACED_LATER } from '@/lib/watch/new-first';
import { notPackSend, PACK_KEYS } from '@/lib/watch/pack-row';
import { addDaysToDateStr, getPlanWeekStart, israelNow, israelToday } from '@/lib/utils';
import { firstOpenDay } from '@/lib/watch/local-day';
import { shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { EVENING_KIND } from '@/lib/watch/evening-reminder';
import type { DaySession } from './model';
import { daySessionMessageWaits } from './server';
import { haveSecond } from './second';
import { keptOwnDay, type KeptOwn } from './own-day';
import { answerReason, countsOf, GENERAL_REASON, neverConfirmed, reasonText, reasonWord, statusOf, type DeliveryLike, type RunnerStatus } from './watch-status';
import { errorCode, noteSwallowed } from '@/lib/errors/swallowed';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';

// "לשלוח לשעונים" for a one-day session (mockup watch-send-v3) — the planner's delivery
// (lib/garmin/push-week.ts, Apple through lib/watch), so it reaches the watch exactly the way
// a planned session does: each runner gets their own pack's paces, with all three packs' paces
// on every step (the club week's rule, lib/plans/watch-paces.ts), and never pace-zone alarms.
//
// The deliveries are workout_deliveries rows with `plan_id` null and the key `day:<date>`, so
// the runner's watch status on the feed (my-watch) sees the day as on the watch. A send:
//   1. writes a QUEUE row per runner (lib/day-session/watch-status.ts) and answers at once;
//   2. delivers three at a time in the background, each runner's earlier copy of this session
//      deleted off the watch first; the queue row goes on success, becomes the failure (with
//      Garmin's reason) when not;
//   3. tells the coach how it went, in one push.
// With `watch_new_before_old` on, the earlier copy and its row go only after the new one is there (lib/garmin/push-week.ts).
// The tracking screen reads the rows (watchStatus) while that runs and at any time after.

type Db = ReturnType<typeof createServerClient>;

const AT_ONCE = 3;
/** How long a runner's delivery waits for another send of the same day to finish. */
const SEND_WAIT_MS = 60_000;
/** From this hour a send for tomorrow comes after the 20:00 reminder, so it brings its own. */
const SYNC_NUDGE_FROM_HOUR = 20;
const PACK: Record<PaceGroupKey, 0 | 1 | 2> = { group1: 0, group2: 1, group3: 2 };

export const dayKey = (date: string) => `day:${date}`;

interface Row extends DeliveryLike { id: string; workout_key?: string | null }

const ROW_COLS = 'id, athlete_id, status, garmin_workout_id, provider, device_confirmed_at, superseded_at, error_message, workout_data, workout_key, created_at';

/** What a screen or a removal says about the watches has to be read: "nobody has it" would delete a session that is on them. */
async function readRows(db: Db, date: string, athleteIds?: string[]): Promise<Row[]> {
  const rows = await tryRows(db, date, athleteIds);
  if (!rows) throw new Error('the deliveries of the day could not be read');
  return rows;
}

/**
 * The date's plan-less rows: ours by key, and Apple's (its adapter keys them itself). Null when they could not be read.
 * `oursDo`: for the send, which uses our own rows only. It also takes those alone when the first read failed for a passing
 * reason; to anybody else that would be a list without the Apple Watches, and nothing says so.
 */
async function tryRows(db: Db, date: string, athleteIds?: string[], opts: { oursDo?: boolean } = {}): Promise<Row[] | null> {
  let q = db.from('workout_deliveries').select(ROW_COLS).is('plan_id', null).eq('workout_date', date)
    .or(`workout_key.eq.${dayKey(date)},provider.eq.apple`);
  if (athleteIds) q = q.in('athlete_id', athleteIds);
  const { data, error } = await q;
  // A pack's library workout on an Apple Watch is not this session.
  if (!error) return ((data || []) as Row[]).filter(notPackSend);
  if (!isMissingColumn(error) && !opts.oursDo) {
    console.error('[day-session/watch] rows unreadable:', errorCode(error));
    return null;
  }
  // Before the Apple columns (migration 138): ours alone, by key.
  let basic = db.from('workout_deliveries').select('id, athlete_id, status, garmin_workout_id, error_message, workout_data, workout_key, created_at')
    .is('plan_id', null).eq('workout_date', date).eq('workout_key', dayKey(date));
  if (athleteIds) basic = basic.in('athlete_id', athleteIds);
  const second = await basic;
  if (second.error) {
    console.error('[day-session/watch] rows unreadable:', errorCode(second.error));
    return null;
  }
  return (second.data || []) as Row[];
}

type Athlete = { id: string; name: string; garmin_auth?: unknown; group_id?: string | null; groups?: { pace_profile?: unknown } | null };

/**
 * Is this send no longer the runner's latest? True when its own place in the queue is gone (a newer
 * send reached them and cleared it, or the session was taken off their watch), or when a newer send
 * of the day has a place there. Only queue rows say who asked last: a delivered row is written when
 * a send ENDS, so an older slow one can carry a later time.
 */
export function isSuperseded(rows: Array<Pick<Row, 'id' | 'workout_data' | 'created_at'>>, queueId: string): boolean {
  const mine = rows.find((r) => r.id === queueId);
  return !mine || rows.some((r) => r.id !== queueId && r.workout_data?.queued === true && r.created_at > mine.created_at);
}

// ── The send ───────────────────────────────────────────────────────────────────────────

/** Why the send leaves somebody out. */
export type LeftOut = 'not_approved' | 'no_watch' | 'monitor_only' | 'own_week';

/**
 * WHO a day-session send reaches, of the people asked for: active, let into the club, with a watch to
 * write to. The send and its preview (lib/coach/send-preview) both ask here, so the number said before
 * is the number sent. `orThrow`, for both: "could not check", never a smaller number.
 */
export async function daySessionTargets(db: Db, athleteIds: string[], opts: { orThrow?: boolean; date?: string } = {}): Promise<{
  athletes: Athlete[]; appleIds: Set<string>; left: Array<{ id: string; name: string; reason: LeftOut }>;
}> {
  const { data: rows, error } = await db.from('athletes')
    .select('id, name, garmin_auth, group_id, groups!group_id(pace_profile)')
    .in('id', athleteIds.length ? athleteIds : ['00000000-0000-0000-0000-000000000000'])
    .eq('status', 'active');
  if (error && opts.orThrow) throw error;
  const active = (rows || []) as Athlete[];
  // Asked here as well as at the delivery itself: `deliver` takes the earlier copy off the
  // watch first, so a refusal (or an approval read that failed) must come before that.
  const approved = await approvedForWatch(db, active.map((a) => a.id), opts);
  // Marked "monitoring only" (lib/watch/monitor-only.ts). Not read throws, whatever `orThrow` says: nobody is sent to on a guess.
  const marked = markStops('club') ? await monitorOnlyOf(db, active.map((a) => a.id)) : new Set<string>();
  // On an easy week (lib/watch/easy-hold.ts): the same, and not read throws too.
  const own = await noClubOn(db, active.map((a) => a.id), opts.date ?? israelToday());
  const found = active.filter((a) => approved.has(a.id) && !marked.has(a.id) && !own.has(a.id));
  const appleIds = await appleCandidates(db, found as never, opts);
  const reached = (a: Athlete) => !!a.garmin_auth || appleIds.has(a.id);
  return {
    athletes: found.filter(reached),
    appleIds,
    left: active.filter((a) => !approved.has(a.id) || marked.has(a.id) || own.has(a.id) || !reached(a))
      .map((a) => ({ id: a.id, name: a.name || '', reason: !approved.has(a.id) ? 'not_approved' : marked.has(a.id) ? 'monitor_only' : own.has(a.id) ? 'own_week' : 'no_watch' })),
  };
}

/**
 * A send that ended well and put nothing on the watch: the day is the runner's own (their coach's
 * workout, or a rest day of their own week), and it stays so. Apple's answer has no ids to go by.
 */
const leftAsItWas = (r: PushResult) => r.status === 'success' && r.workoutIds?.length === 0;

export interface StartedSend {
  queued: number;
  skipped: number;
  /** Of `queued`, who keeps the day their own coach filled and gets nothing. Absent: nobody. Null: could not be checked. */
  keptOwn?: KeptOwn | null;
  /** Neither queued nor skipped: how many have the date's second session, so this one is not theirs (./second.ts). Absent: nobody. */
  otherSession?: number;
  /**
   * Item 142, a send to more than one: does their message wait for an approval, or could it not be put to the owner. Known a moment after the
   * answer's other fields, long before `work` is over. Absent: nothing is left unsaid.
   */
  asked?: Promise<HeldNote>;
  /** Whom it did not reach. Filled while `work` runs, so read it after that. */
  failed?: string[];
  work: Promise<void>;
}

/** Who gets it could not be read. Nothing was queued, deleted or sent. */
export class RunnersNotRead extends Error {
  constructor(cause: unknown) {
    super('runners-not-read', { cause });
    this.name = 'RunnersNotRead';
  }
}

/**
 * The earlier copies off the watch. Answers the rows whose workout is, or may be, still there: a delete
 * that failed is not a workout that is gone, so Garmin is asked (as the weekly send does,
 * lib/garmin/push-week.ts), and only a clear "not found" lets the record go. When Garmin does not
 * answer that either, it is not asked about the next one: each question can wait out a whole timeout.
 */
async function takeOldCopiesOff(garmin: GarminClient, old: Row[]): Promise<string[]> {
  const stays: string[] = [];
  let answers = true;
  for (const r of old) {
    if (!r.garmin_workout_id) continue;
    try {
      await garmin.deleteWorkout(r.garmin_workout_id);
    } catch {
      const there = answers ? await garmin.workoutExists(r.garmin_workout_id).catch(() => null) : null;
      if (there === null) answers = false;
      if (there !== false) stays.push(r.id);
    }
  }
  return stays;
}

const isOldCopy = (r: Row) => r.status === 'failed' && r.error_message === REPLACED_LATER && !!r.garmin_workout_id;

/**
 * The record of a copy that could not be taken off stays: it holds the only id the next send, or
 * taking the session off the watches, can remove it by. Marked as replaced, so that no screen reads
 * it as the session being on the watch.
 */
async function keepAsReplaced(db: Db, ids: string[]): Promise<void> {
  console.error(`[day-session/watch] an earlier copy may still be on the watch, its record is kept: ${ids.length}`);
  const failed = { status: 'failed', error_message: REPLACED_LATER };
  const { error } = await db.from('workout_deliveries').update({ ...failed, superseded_at: new Date().toISOString() }).in('id', ids);
  // Before the Apple columns (migration 138).
  if (error) await db.from('workout_deliveries').update(failed).in('id', ids);
}

/**
 * Queue the runners and start delivering. `work` is the delivery itself, for the route to keep
 * alive past its answer (`after`). Runners with no watch to write to are skipped, not queued.
 * Throws RunnersNotRead when that is not known: "skipped" would say they have no watch.
 * `today`: the runner's own date, on their own reconnect (lib/watch/reconnect.ts). A coach's send doesn't know it.
 */
export async function startDaySessionSend(s: DaySession, athleteIds: string[], senderId: string | null, today?: string): Promise<StartedSend> {
  // A day that has passed is not sent, and what is on the watches from it stays.
  if (s.date < firstOpenDay(today)) return { queued: 0, skipped: athleteIds.length, work: Promise.resolve() };
  const db = createServerClient();
  const { athletes: found, appleIds } = await daySessionTargets(db, athleteIds, { orThrow: true, date: s.date }).catch((err) => { throw new RunnersNotRead(err); });
  const skipped = athleteIds.length - found.length;
  // One session a person a day: whose pack has the second one does not get this one on the watch.
  const second = await haveSecond(db, found.map((a) => a.id), s.date).catch((err) => { throw new RunnersNotRead(err); });
  const athletes = second.size ? found.filter((a) => !second.has(a.id)) : found;
  const otherSession = second.size ? { otherSession: second.size } : {};
  if (!athletes.length) return { queued: 0, skipped, ...otherSession, work: Promise.resolve() };

  // One session in the planner's shape, and each pack's copy of it.
  const dayOfWeek = new Date(`${s.date}T12:00:00`).getDay();
  const base = normalizeWorkoutParts({ workouts: [{ dayOfWeek, name: s.title || 'אימון', steps: s.steps }] }).workouts;
  const grouped = splitIntoGroups({ workouts: base });
  const weekStartDate = getPlanWeekStart(new Date(`${s.date}T12:00:00`));
  const packKey = await packKeyReader(db);
  const keptOwn = await keptOwnDay(db, athletes, s.date);

  const { data: queuedRows } = await db.from('workout_deliveries').insert(athletes.map((a) => ({
    plan_id: null, athlete_id: a.id, workout_date: s.date, workout_key: dayKey(s.date),
    workout_data: { queued: true }, status: 'pending',
  }))).select('id, athlete_id');
  const queueOf = new Map(((queuedRows || []) as Array<{ id: string; athlete_id: string }>).map((r) => [r.athlete_id, r.id]));

  const results: PushResult[] = [];
  const failed: string[] = [];
  // Item 142: to more than one runner, neither "on your watch" at the Apple ack nor "sync your watch" below is said. The session's own
  // message, once approved, is the one message.
  const unsaid = athleteIds.length > 1 && await watchMessageHeld();
  // It has none yet, and the coach did not turn it off (kept out of the feed so far): what those with an Apple Watch would have been told goes
  // to the owner as one question, as a library workout does. After 20:00 for tomorrow, those with a Garmin too. "Tell everybody" off = nobody is told.
  const asks = unsaid && s.notify && !s.notifiedAt;
  const late = () => s.date === addDaysToDateStr(israelToday(), 1) && israelNow().hour >= SYNC_NUDGE_FROM_HOUR;
  const onApple = (a: Athlete) => resolveWatchProvider(a as never, appleIds) === 'apple';
  const handed: Handed[] = [];
  // For tomorrow after 20:00 there is one question, at the end, with those who have a Garmin in it: the answer says now that their message waits.
  const together = asks && late() && athletes.some((a) => !onApple(a) && !keptOwn?.some((k) => k.athleteId === a.id));
  const ask = async (): Promise<HeldNote> => {
    const some = handed.splice(0);
    if (!some.length) return { waits: false, lost: false };
    // Loaded here: it brings the planner's senders with it.
    const { askForMany } = await import('@/lib/watch/group-message');
    const r = await askForMany(db, some, { packKey: `day-session:${s.date}` });
    return { waits: r.waits.size > 0, lost: r.lost.size > 0 };
  };
  const deliver = async (athlete: Athlete) => {
    const queueId = queueOf.get(athlete.id);
    if (queueId) await db.from('workout_deliveries').update({ workout_data: { queued: true, started: true } }).eq('id', queueId);
    let result: PushResult | null;
    try {
      const own: ParsedWorkout[] = grouped[packKey(athlete.group_id)]?.workouts ?? base;
      const plannedWorkouts = withDayNote(withGroupPaces(normalizeWorkoutParts({ workouts: own }).workouts, grouped), s);
      const provider = resolveWatchProvider(athlete as never, appleIds);
      // Taking the earlier copy off is part of the send, so the day is held around both.
      const out = await withSendLock(db, athlete.id, [s.date], async (): Promise<PushResult | null> => {
      // Marked since the runners were queued: asked before the earlier copy goes, for the mark takes nothing off a watch.
      // Once, and before anything is deleted: the push goes by this answer (`mayGo`).
      if (!(await mayReceiveWorkouts(db, athlete.id))) return { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: NOT_APPROVED_ERROR };
      const stop = await clubSendStop(db, athlete.id, s.date);
      if (stop) return 'monitorOnly' in stop ? null : { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', ...stop };
      // The earlier copy of this session off this watch, and its rows, first. Read now, not when the
      // runners were queued: another send may have finished in between, and its copy is the earlier one.
      const read = await tryRows(db, s.date, [athlete.id], { oursDo: true });
      const rowsNow = (read ?? []).filter((r) => r.workout_key === dayKey(s.date));
      // A long send can get here after a newer, corrected one: that one stands, and nothing is touched.
      if (queueId && read && isSuperseded(rowsNow, queueId)) return null;
      // Already run off the watch: that copy, and the row that ties the run to it, stay.
      if ((await ranDeliveries(db, athlete.id, s.date, s.date)).some((r) => !r.plan_id && r.workout_key === dayKey(s.date))) return null;
      const queuedAt = rowsNow.find((r) => r.id === queueId)?.created_at ?? '';
      // Not this send's own place in the queue, nor that of one asked for after it.
      const old = (await onThisAccount(db, rowsNow)).filter((r) => r.id !== queueId
        && !(r.workout_data?.queued === true && r.status === 'pending' && r.created_at > queuedAt));
      const stays: string[] = [];
      const onGarmin = provider !== 'apple' && !!athlete.garmin_auth;
      const newFirst = onGarmin && await newBeforeOld(db, athlete.id);
      const takeOff = async (copies: Row[]) => {
        const garmin = new GarminClient(athlete.garmin_auth as never);
        const left = await takeOldCopiesOff(garmin, copies);
        await persistRefreshedGarminTokens(db, athlete.id, garmin);
        return left;
      };
      // Their rows are what the push finds them by, so they stay until it is over.
      const held = newFirst ? old.filter((r) => !!r.garmin_workout_id) : [];
      if (onGarmin && !newFirst) {
        // The send below stops when it can't read whose day it is: asked before the earlier copy goes.
        if (old.length) await personalDeliveryDays(db, athlete.id, weekStartDate, { orThrow: true });
        stays.push(...await takeOff(old));
      }
      const gone = old.filter((r) => !stays.includes(r.id) && !held.includes(r));
      if (gone.length) await db.from('workout_deliveries').delete().in('id', gone.map((r) => r.id));
      if (stays.length) await keepAsReplaced(db, stays);
      const input = {
        supabase: db, athlete: athlete as never, plannedWorkouts, weekStartDate, planId: null,
        // A club session: the pace is text on the watch, never an alarm.
        paceTarget: false,
        today,
        // The session's own push already told everyone; one more about the watch is noise.
        notify: false,
        unsaid,
        ...(asks && (provider === 'apple' || late()) ? { hand: (message: Handed['message'], updated: boolean) => { handed.push({ message, updated }); } } : {}),
        lockHeld: true,
        mayGo: true as const,
      };
      if (provider === 'apple') return deliverWeek('apple', input);
      const sent = await pushWeekToAthlete({ ...input, cleanDayOnce: true, deliveryKey: dayKey(s.date), newFirst });
      if (held.length && sent.status === 'success' && !sent.behind) {
        // Nothing went, the day is the runner's own: the earlier copy goes, as it does without the switch.
        const left = leftAsItWas(sent) ? await takeOff(held) : null;
        if (left) {
          const off = held.filter((r) => !left.includes(r.id)).map((r) => r.id);
          if (off.length) await db.from('workout_deliveries').delete().in('id', off);
          if (left.length) await keepAsReplaced(db, left);
        } else if (sent.oldStays?.length) {
          const { data: still } = await db.from('workout_deliveries').select('id')
            .in('id', held.filter((r) => !sent.workoutIds?.includes(r.garmin_workout_id!)).map((r) => r.id));
          if (still?.length) await keepAsReplaced(db, (still as Array<{ id: string }>).map((r) => r.id));
        }
      }
      return sent;
      // Nobody waits on this answer, so it takes its turn behind a send of the same day.
      }, { waitMs: SEND_WAIT_MS });
      result = out.busy
        ? { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: SEND_RUNNING_ERROR, busy: true }
        : out.value;
    } catch (err) {
      result = { athleteId: athlete.id, athleteName: athlete.name, status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
    if (!result) {
      // Not a success and not a failure of this send: the newer one answers for the runner.
      if (queueId) await db.from('workout_deliveries').delete().eq('id', queueId);
      return;
    }
    results.push(result);
    if (result.status !== 'success') {
      failed.push(athlete.id);
      // The screens get a reason of ours (watchStatus); what was really said is on the row, when there is one.
      console.error('[day-session/watch] send failed:', athlete.id, reasonWord(result.error));
    }
    if (queueId) {
      if (result.status === 'success') await db.from('workout_deliveries').delete().eq('id', queueId);
      else await db.from('workout_deliveries').update({ status: 'failed', error_message: result.error || 'failed', workout_data: { queued: true, started: true } }).eq('id', queueId);
    }
    // The runner is not told now: the 20:00 reminder covers it (lib/watch/evening-reminder.ts),
    // and reconnecting sends it by itself (lib/watch/reconnect.ts).
  };

  const toAll = async (list: Athlete[]) => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
      while (next < list.length) await deliver(list[next++]!);
    }));
  };
  // Those with an Apple Watch first when there is a question about them: it is a few writes of ours, and the answer to the coach waits for it.
  const first = asks ? toAll(athletes.filter(onApple)).then(() => (together ? { waits: true, lost: false } : ask()))
    .catch((err): HeldNote => { console.error('[day-session/watch] the message was not put to the owner:', errorCode(err)); return { waits: false, lost: true }; }) : null;
  const asked = together ? Promise.resolve<HeldNote>({ waits: true, lost: false }) : first ? first
    : unsaid && s.notifiedAt ? daySessionMessageWaits(s.date).then((waits): HeldNote => ({ waits, lost: false })) : undefined;
  const work = (async () => {
    if (first) { await first; await toAll(athletes.filter((a) => !onApple(a))); await ask(); } else await toAll(athletes);
    // A session for TOMORROW sent after 20:00 missed the evening reminder, and Garmin only
    // has it on the account: it reaches the watch at the next sync. One push to each runner
    // it reached, so the watch has it by the morning (2026-10-19 — 19.10 was on Ofer's
    // account and not on his watch at 07:05).
    const reached = results.filter((r) => r.status === 'success' && !leftAsItWas(r));
    const nowParts = israelNow();
    if (!unsaid && s.date === addDaysToDateStr(israelToday(), 1) && nowParts.hour >= SYNC_NUDGE_FROM_HOUR) {
      for (const r of reached) {
        try {
          await notifyAthlete({
            athleteId: r.athleteId, kind: 'watch_sync',
            copy: watchSyncCopy,
            url: '/feed', tag: `watch-sync-${s.date}`, category: 'workouts',
          });
        } catch (err) { noteSwallowed('day-session.watch', err); /* best-effort */ }
      }
    }
    // One push to the coach with how it went. Who kept a day of their own is said apart: neither sent nor missed.
    if (senderId && results.length) {
      const own = results.filter(leftAsItWas).length;
      try {
        await notifyAthlete({
          athleteId: senderId, kind: 'day_session_watch',
          // Garmin accepted it — the account, not the device; it shows on a watch after a sync.
          copy: (locale) => daySessionWatchCopy(locale, { ok: reached.length, total: results.length - own, own }),
          url: `/dashboard/day-session?date=${s.date}&track=1`, tag: `day-session-watch-${s.date}`, category: 'management',
        });
      } catch (err) { noteSwallowed('day-session.watch', err); /* best-effort */ }
    }
  })();
  return { queued: athletes.length, skipped, ...(asked ? { asked } : {}), ...otherSession, ...(keptOwn?.length === 0 ? {} : { keptOwn }), failed, work };
}

// ── Taking it off the watches (Ofer, 2026-10-18) ───────────────────────────────────────
//
// A send is recorded in one of two places, by age: the first version of "לשלוח לשעונים"
// kept the Garmin ids on the session itself (day_sessions.watch_deliveries.ids,
// { athleteId: [garminWorkoutId] }, migration 152); the current one writes workout_deliveries
// rows keyed `day:<date>`. Reading only the rows would call a session sent the old way
// "on no watch" and leave it on all of them — so both are read, per runner.
//
// The screen removes one runner at a time and shows each answer: deleted, then ASKED BACK —
// only Garmin saying the workout is gone counts as removed. Apple watches read the rows, so
// for them dropping the rows is the removal.

export interface WatchHolder {
  athleteId: string;
  name: string;
  garminIds: string[];
  apple: boolean;
}

/** Both records of a send, per runner: Garmin ids from either, and whether Apple has it. Pure. */
export function mergeHolders(
  date: string,
  rows: Array<Pick<DeliveryLike, 'athlete_id' | 'garmin_workout_id' | 'provider'> & { workout_key?: string | null }>,
  legacy: unknown,
): Map<string, { garmin: Set<string>; apple: boolean }> {
  const by = new Map<string, { garmin: Set<string>; apple: boolean }>();
  const entry = (id: string) => {
    let e = by.get(id);
    if (!e) { e = { garmin: new Set(), apple: false }; by.set(id, e); }
    return e;
  };
  for (const r of rows) {
    if (r.provider === 'apple') entry(r.athlete_id).apple = true;
    else if (r.workout_key === dayKey(date)) {
      const e = entry(r.athlete_id);
      if (r.garmin_workout_id) e.garmin.add(r.garmin_workout_id);
    }
  }
  const ids = (legacy as { ids?: Record<string, unknown> } | null | undefined)?.ids || {};
  for (const [athleteId, list] of Object.entries(ids)) {
    for (const g of Array.isArray(list) ? list : []) if (typeof g === 'string' || typeof g === 'number') entry(athleteId).garmin.add(String(g));
  }
  return by;
}

/** Everybody the date's session reached, from both records. Throws when either could not be read. */
export async function watchHolders(date: string): Promise<WatchHolder[]> {
  const db = createServerClient();
  const [rows, legacy] = await Promise.all([
    readRows(db, date),
    db.from('day_sessions').select('watch_deliveries').eq('session_date', date).maybeSingle(),
  ]);
  // Not read is not "sent to nobody the old way": the session would stay on their watches.
  if (legacy.error && !isSchemaMissing(legacy.error)) throw legacy.error;
  // A copy on a Garmin account they left can't be reached from this one, and must not stop taking this one off.
  const by = mergeHolders(date, await onThisAccount(db, rows), (legacy.data as { watch_deliveries?: unknown } | null)?.watch_deliveries);
  if (!by.size) return [];
  const { data, error: namesError } = await db.from('athletes').select('id, name').in('id', [...by.keys()]);
  if (namesError) throw namesError;
  const names = new Map(((data || []) as Array<{ id: string; name: string | null }>).map((a) => [a.id, a.name || '']));
  return [...by.entries()]
    .map(([athleteId, e]) => ({ athleteId, name: names.get(athleteId) || '', garminIds: [...e.garmin], apple: e.apple }))
    .sort((x, y) => x.name.localeCompare(y.name));
}

const NOT_REMOVED = 'לא הצלחנו להסיר את האימון. אפשר לנסות שוב.';

export type RemoveResult =
  | { athleteId: string; status: 'removed' }
  | { athleteId: string; status: 'failed'; error: string };

/**
 * One runner's copy off their watch, then checked. Safe to repeat: a workout already gone
 * deletes as a no-op and checks as gone. The runner's day:<date> rows go only once Garmin
 * confirms, so a failure stays visible to a retry.
 */
export async function removeFromOneWatch(date: string, athleteId: string): Promise<RemoveResult> {
  const holder = (await watchHolders(date)).find((h) => h.athleteId === athleteId);
  if (!holder) return { athleteId, status: 'removed' };
  const db = createServerClient();
  // What is on an earlier account is not taken off it, so its row stays. Not read: throws before anything is taken off.
  const elsewhere = (await changeOn(db)) ? (await readRows(db, date, [athleteId])).filter(onEarlierAccount).map((r) => r.id) : [];
  // Taking the session off drops the date's Apple rows: a pack's library workout stays, also for whoever moved to Garmin
  // since and has the session only there. Not read: nothing is taken off.
  const packs = await db.from('workout_deliveries').select('id').is('plan_id', null).eq('workout_date', date).eq('athlete_id', athleteId).like('workout_key', PACK_KEYS);
  if (packs.error) throw packs.error;
  elsewhere.push(...((packs.data || []) as Array<{ id: string }>).map((r) => r.id));
  if (holder.garminIds.length) {
    const { data, error } = await db.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
    // The caller answers it as a failure to try again, not as a watch that is gone.
    if (error) throw error;
    const auth = (data as { garmin_auth?: unknown } | null)?.garmin_auth;
    if (!auth) return { athleteId, status: 'failed', error: 'השעון כבר לא מחובר — אי אפשר להגיע אליו' };
    const garmin = new GarminClient(auth as never);
    try {
      for (const id of holder.garminIds) {
        try { await garmin.deleteWorkout(id); } catch { /* already gone: the check below decides */ }
        if (await garmin.workoutExists(id)) return { athleteId, status: 'failed', error: 'Garmin עדיין מראה את האימון' };
      }
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      console.error('[day-session/watch] not removed:', athleteId, reasonWord(said), errorCode(err));
      const reason = reasonText(said);
      return { athleteId, status: 'failed', error: reason === GENERAL_REASON ? NOT_REMOVED : reason };
    } finally {
      await persistRefreshedGarminTokens(db, athleteId, garmin);
    }
  }
  const drop = () => {
    const q = db.from('workout_deliveries').delete().is('plan_id', null).eq('workout_date', date).eq('athlete_id', athleteId);
    return elsewhere.length ? q.not('id', 'in', `(${elsewhere.join(',')})`) : q;
  };
  const { error } = await drop().or(`workout_key.eq.${dayKey(date)},provider.eq.apple`);
  // Before the Apple columns (migration 138): ours alone, by key. After any other error that would leave Apple's row and look done.
  const { error: left } = isMissingColumn(error)
    ? await drop().eq('workout_key', dayKey(date))
    : { error };
  // For an Apple Watch the rows are the workout: still there, it was not removed. A second try finishes it.
  if (left) {
    console.error('[day-session/watch] rows not removed:', errorCode(left));
    return { athleteId, status: 'failed', error: NOT_REMOVED };
  }
  return { athleteId, status: 'removed' };
}

// ── The tracking ───────────────────────────────────────────────────────────────────────

export interface RunnerRow extends RunnerStatus {
  name: string;
  pack: 0 | 1 | 2;
  /** Whose `pack` is 2 and who is in the fourth pack: it runs pack 3's list, and the installed apps know three. */
  fourth?: true;
  /**
   * For a failure they can fix: the 20:00 reminder the evening before (lib/watch/evening-reminder.ts)
   * — 'tonight' while it is still to come, the time once it went, null when there is none (the
   * session is today, or the failure is Garmin's).
   */
  reminder: 'tonight' | string | null;
  /** Only when true: the day passed with no confirmation from the iPhone (`state` and `counts` still say waiting). */
  unconfirmed?: true;
}

export interface WatchStatusAnswer {
  /** The last send's first queue time; null = never sent. */
  sentAt: string | null;
  runners: RunnerRow[];
  counts: ReturnType<typeof countsOf>;
  /** Active members with no watch to write to — "בלי שעון מחובר". */
  noWatch: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true }>;
  /**
   * Whose watch may still hold an earlier version of this session: Garmin did not confirm that it is gone.
   * Said beside their state in `runners`, not instead of it. Emptied by the next send or removal that works.
   */
  oldCopies: Array<{ athleteId: string; name: string }>;
}

export async function watchStatus(date: string): Promise<WatchStatusAnswer> {
  const db = createServerClient();
  const rows = await readRows(db, date);
  const runners = statusOf(rows);
  // A Garmin copy kept only so that it can still be removed (keepAsReplaced) is not this send.
  const sends = rows.filter((r) => !isOldCopy(r));
  const { data: members, error: membersError } = await db.from('athletes').select('id, name, garmin_auth:has_garmin, group_id').eq('coach_id', COACH_ID).eq('status', 'active');
  // Not read: the runners would have no names, and nobody would be listed as without a watch.
  if (membersError) throw membersError;
  const all = (members || []) as Athlete[];
  const appleIds = await appleCandidates(db, all as never, { orThrow: true });
  const { keyOf: packKey, isFourth } = await packReaders(db);
  const byId = new Map(all.map((a) => [a.id, a]));
  // The 20:00 reminder only ever covers tomorrow's session.
  const today = israelToday();
  const remindable = date > today;
  const fixableIds = runners.filter((r) => r.state === 'failed' && (shouldTellAthlete(r.error) || !byId.get(r.athleteId)?.garmin_auth)).map((r) => r.athleteId);
  const sentAt = new Map<string, string>();
  if (remindable && fixableIds.length) {
    const { data: rem } = await db.from('scheduled_notifications').select('audience_id, last_sent_at')
      .eq('kind', EVENING_KIND).in('audience_id', fixableIds).gte('last_sent_at', new Date(`${addDaysToDateStr(date, -1)}T00:00:00+03:00`).toISOString());
    for (const r of (rem || []) as Array<{ audience_id: string; last_sent_at: string }>) sentAt.set(r.audience_id, r.last_sent_at);
  }
  const pack = (id: string) => PACK[packKey(byId.get(id)?.group_id)] ?? 1;
  const fourth = (id: string) => (isFourth(byId.get(id)?.group_id) ? { fourth: true as const } : {});
  return {
    sentAt: sends.length ? sends.map((r) => r.created_at).sort()[0] : null,
    runners: runners
      .map((r) => ({
        ...r, error: r.state === 'failed' ? answerReason(r.error) : null, name: byId.get(r.athleteId)?.name || '', pack: pack(r.athleteId), ...fourth(r.athleteId),
        reminder: remindable && fixableIds.includes(r.athleteId) ? sentAt.get(r.athleteId) ?? 'tonight' : null,
        ...(neverConfirmed(r, date, today) ? { unconfirmed: true as const } : {}),
      }))
      .sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name)),
    counts: countsOf(runners),
    oldCopies: [...new Set(rows.filter(isOldCopy).map((r) => r.athlete_id))]
      .map((athleteId) => ({ athleteId, name: byId.get(athleteId)?.name || '' }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    noWatch: all.filter((a) => !a.garmin_auth && !appleIds.has(a.id))
      .map((a) => ({ athleteId: a.id, name: a.name || '', pack: pack(a.id), ...fourth(a.id) }))
      .sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name)),
  };
}
