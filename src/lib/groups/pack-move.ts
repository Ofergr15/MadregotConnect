import { dropPlanCopies } from '@/lib/plans/drop-copies';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { packKeyReader } from '@/lib/plans/pack-key';
import { withGroupPaces } from '@/lib/plans/watch-paces';
import { hasSteps } from '@/lib/plans/workout-parsing';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { personalDeliveryDays } from '@/lib/garmin/push-week';
import { appleCandidates, deliverWeek, resolveWatchProvider } from '@/lib/watch';
import { isFeatureEnabled } from '@/lib/features/server';
import { changeMessagesOn } from '@/lib/notifications/change-messages';
import { notifyAthlete } from '@/lib/push';
import { packLeftCopy, packMovedCopy } from '@/lib/notifications/copy';
import { laneOfName, recordPackChange } from './pack-history';
import { notPackSend } from '@/lib/watch/pack-row';
import { errorCode } from '@/lib/errors/swallowed';
import { bonesOfDelivery, bonesOfWorkout } from './watch-bones';

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * What happens after a member changes pack (plan: ~/.cache/madregot/pack-change).
 *
 * The watch normally needs nothing: a club week prints all three packs' paces on
 * every step (lib/plans/watch-paces.ts), and the three copies have had the same
 * structure in every week checked. This module looks anyway, for the days still
 * ahead, and re-sends only those days to this one runner if their new pack's copy
 * is a different workout — more reps, other minutes — rather than other paces.
 */

/** A step with every pace-only field removed: what is left is the workout's shape. */
function shape(step: WorkoutStep): unknown {
  const { targetPaceMinPerKm, targetPaceMaxPerKm, notes, groupPaces, repeatSteps, ...rest } = step as WorkoutStep & { groupPaces?: unknown };
  void targetPaceMinPerKm; void targetPaceMaxPerKm; void notes; void groupPaces;
  return repeatSteps ? { ...rest, repeatSteps: repeatSteps.map(shape) } : rest;
}

/**
 * Days of the week (0 = the plan week's first day) from `fromDow` on, where the
 * two packs' copies are not the same workout. Paces and pace notes don't count —
 * the watch shows every pack's pace anyway. A workout missing from either side
 * counts as different.
 */
export function daysWithDifferentShape(
  oldCopy: ParsedWorkout[],
  newCopy: ParsedWorkout[],
  fromDow: number,
): number[] {
  const a = normalizeWorkoutParts({ workouts: oldCopy }).workouts;
  const b = normalizeWorkoutParts({ workouts: newCopy }).workouts;
  const key = (w: ParsedWorkout) => w.workoutKey || `${w.dayOfWeek}`;
  const byKeyB = new Map(b.map((w) => [key(w), w]));
  const out = new Set<number>();
  for (const w of a) {
    if (w.dayOfWeek < fromDow) continue;
    const other = byKeyB.get(key(w));
    if (!other || JSON.stringify(w.steps.map(shape)) !== JSON.stringify(other.steps.map(shape))) out.add(w.dayOfWeek);
  }
  for (const w of b) if (w.dayOfWeek >= fromDow && !a.some((x) => key(x) === key(w))) out.add(w.dayOfWeek);
  return [...out].sort((x, y) => x - y);
}

const dowOf = (weekStart: string, date: string) =>
  Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${weekStart}T12:00:00Z`)) / 86_400_000);

/**
 * What a move would do on the watch, read-only (task 152's effect summary, and the first
 * half of the watch check below). `reason` says why nothing is re-sent when nothing is.
 */
export interface WatchEffect {
  weekStart: string;
  /** The plan variant (group1..3) the watch's paces came from, before and after. */
  fromKey: PaceGroupKey | null;
  toKey: PaceGroupKey | null;
  /** Days still ahead this plan week (0 = Sunday) already on the watch. */
  onWatchDays: number[];
  /** Of those, the days whose workout is a different workout in the new pack — re-sent. */
  resendDays: number[];
  /** On the watch, and the new pack runs less or nothing that day: nothing takes its place, so it stays. */
  leftDays?: number[];
  /** Only the new pack runs that day. Not on the watch, and not sent. */
  missingDays?: number[];
  reason: 'no_plan' | 'flat_plan' | 'nothing_on_watch' | 'same_variant' | 'same_workouts' | 'personal_week' | 'resend' | 'not_updated';
}

type Loaded = {
  effect: WatchEffect;
  plan?: { id: string };
  stored?: Record<PaceGroupKey, { workouts?: ParsedWorkout[] }>;
  athlete?: { id: string; name: string | null; email?: string | null; garmin_auth?: unknown };
  packKey?: (groupId: string | null) => PaceGroupKey;
  /** The same week, as it would be told of somebody who comes from this pack. */
  comingFrom?: (key: PaceGroupKey) => Promise<WatchEffect>;
  /** The days of their own week, which a club send leaves alone. */
  ownDays?: () => Promise<Set<number>>;
};

async function loadWatchEffect(
  supabase: SupabaseServer,
  p: { athleteId: string; fromGroupId: string | null; toGroupId: string | null; fromDate: string; fromKey?: PaceGroupKey },
): Promise<Loaded> {
  const weekStart = planWeekStartOf(p.fromDate);
  const fromDow = dowOf(weekStart, p.fromDate);
  const base: WatchEffect = { weekStart, fromKey: null, toKey: null, onWatchDays: [], resendDays: [], reason: 'no_plan' };
  const [{ data: plan, error: e1 }, packKey, { data: athlete, error: e3 }, { data: delivered, error: e4 }] = await Promise.all([
    supabase.from('weekly_plans').select('id, parsed_workouts')
      .eq('coach_id', COACH_ID).eq('week_start_date', weekStart).is('athlete_id', null)
      .in('status', [...PLAN_STATUSES]).order('status', { ascending: false }).limit(1).maybeSingle(),
    packKeyReader(supabase),
    supabase.from('athletes').select('id, name, email, garmin_auth').eq('id', p.athleteId).maybeSingle(),
    supabase.from('workout_deliveries').select('workout_date, workout_key')
      .eq('athlete_id', p.athleteId).eq('status', 'success')
      .gte('workout_date', p.fromDate).lte('workout_date', addDaysToDateStr(weekStart, 6)),
  ]);
  // Not read is not "no plan" or "nothing on the watch": previewWatchEffect answers null (the screen says it could not check).
  const unread = e1 ?? e3 ?? e4;
  if (unread) throw unread;
  const stored = plan?.parsed_workouts as Record<PaceGroupKey, { workouts?: ParsedWorkout[] }> | null;
  if (!plan) return { effect: base };
  let own: Set<number> | null = null;
  const ownDays = async () => own ??= await ownDaysLeft(supabase, athlete ?? undefined, weekStart);
  if (!stored || !('group1' in stored)) return { effect: { ...base, reason: 'flat_plan' }, stored: stored ?? undefined, ownDays };
  const onWatchDays = [...new Set((delivered || []).filter(notPackSend).map((d: { workout_date: string }) => dowOf(weekStart, d.workout_date)))].sort((a, b) => a - b);
  const fromKey = p.fromKey ?? packKey(p.fromGroupId);
  const toKey = packKey(p.toGroupId);
  const effect: WatchEffect = { ...base, fromKey, toKey, onWatchDays, reason: 'nothing_on_watch' };
  // Not sent to this runner this week: nothing on the watch to fix.
  if (!athlete || onWatchDays.length === 0) return { effect, stored, ownDays };
  const comingFrom = async (from: PaceGroupKey): Promise<WatchEffect> => {
    if (from === toKey) return { ...effect, fromKey: from, reason: 'same_variant' };
    const days = daysWithDifferentShape(stored[from]?.workouts || [], stored[toKey]?.workouts || [], fromDow);
    const theirs = await ownDays();
    const runs = (key: PaceGroupKey, d: number) => normalizeWorkoutParts({ workouts: stored[key]?.workouts || [] }).workouts
      .filter((w) => w.dayOfWeek === d && hasSteps(w)).length;
    // Only days that are on the watch now; a day never sent is the coach's to send. Nothing goes without a replacement.
    const there = days.filter((d) => onWatchDays.includes(d) && !theirs.has(d));
    const resendDays = there.filter((d) => runs(toKey, d) > 0 && runs(toKey, d) >= runs(from, d));
    const leftDays = there.filter((d) => !resendDays.includes(d) && runs(from, d) > 0);
    // Someone with a week of their own gets what their coach sends, not the club's other days.
    const missingDays = theirs.size ? [] : days.filter((d) => !onWatchDays.includes(d) && runs(from, d) === 0 && runs(toKey, d) > 0);
    const reason = resendDays.length ? 'resend' : leftDays.length || missingDays.length ? 'not_updated'
      : onWatchDays.some((d) => theirs.has(d)) ? 'personal_week' : 'same_workouts';
    return { ...effect, fromKey: from, resendDays, leftDays, missingDays, reason };
  };
  return { effect: await comingFrom(fromKey), plan, stored, athlete, packKey, comingFrom, ownDays };
}

/**
 * The week's days (0 = Sunday) that carry a workout of the runner's own week and stay as they are: the
 * send leaves these alone, on Garmin and in the iPhone's queue. With no watch nothing is sent, so none is said to stay.
 */
async function ownDaysLeft(supabase: SupabaseServer, athlete: Loaded['athlete'], weekStart: string): Promise<Set<number>> {
  if (!athlete) return new Set();
  const live = !athlete.garmin_auth;
  if (live && !(await appleCandidates(supabase, [{ id: athlete.id, name: athlete.name || '' }], { orThrow: true })).size) return new Set();
  return new Set([...await personalDeliveryDays(supabase, athlete.id, weekStart, { orThrow: true, ...(live ? { live } : {}) })].map((d) => dowOf(weekStart, d)));
}

/** The effect summary alone: nothing is written and nothing is sent. Never throws (null on a failed read). */
export async function previewWatchEffect(
  supabase: SupabaseServer,
  p: { athleteId: string; fromGroupId: string | null; toGroupId: string | null; fromDate: string },
): Promise<WatchEffect | null> {
  try {
    return (await loadWatchEffect(supabase, p)).effect;
  } catch (err) {
    console.error('pack-move: watch preview failed', errorCode(err));
    return null;
  }
}

/** What the move really did on the watch, in days of the week (0 = Sunday). */
export interface WatchOutcome {
  sent: number[];
  /** Different in the new pack, and the watch doesn't show it: it stayed, it wasn't sent, or the send failed. */
  notUpdated: number[];
  /** Sent, but Garmin refused to delete the earlier workout: both are there. */
  both: number[];
  /** What is on the watch could not be read. */
  unread?: boolean;
}

interface Resend {
  athleteId: string; fromGroupId: string | null; toGroupId: string | null; fromDate: string;
  /** Of the days that differ, these alone (0 = Sunday). */
  only?: readonly number[];
  /** What is on the watch is this pack's, whatever `fromGroupId` says. */
  fromKey?: PaceGroupKey;
}

/**
 * The watch check: re-sends the days that need it, usually none. An old workout goes only once its
 * replacement is on the account. Never throws.
 *
 * Moved again while this was being sent: that move's own send was refused, as one was running, and this one has just put a pack's
 * workouts there that the runner is no longer in. So the pack is read once more after a send, and every day that differs between
 * that pack and the one they are in now goes again, also one the first send had no need of. Once: what happens during that second send is told by `behindAfterMove`.
 */
export async function resendIfShapeChanged(supabase: SupabaseServer, p: Resend): Promise<WatchOutcome> {
  const out = await sendChangedDays(supabase, p);
  if (!out.sent.length) return out;
  try {
    const { data, error } = await supabase.from('athletes').select('group_id').eq('id', p.athleteId).maybeSingle();
    if (error) throw error;
    const now = (data?.group_id as string | null | undefined) ?? null;
    if (!data || now === p.toGroupId) return out;
    await sendChangedDays(supabase, { athleteId: p.athleteId, fromGroupId: p.toGroupId, toGroupId: now, fromDate: p.fromDate });
    // Of the pack this move was to, nothing is said to be on the watch.
    return { ...out, sent: [], notUpdated: [...new Set([...out.sent, ...out.notUpdated])].sort((a, b) => a - b) };
  } catch (err) {
    console.error('pack-move: the pack after the send was not read', errorCode(err));
    return out;
  }
}

/** One send of the days that differ. Never throws. */
async function sendChangedDays(supabase: SupabaseServer, p: Resend): Promise<WatchOutcome> {
  let known: WatchOutcome | null = null; // what is true as long as nothing was sent
  try {
    const { effect, plan, stored, athlete } = await loadWatchEffect(supabase, p);
    const resend = p.only ? effect.resendDays.filter((d) => p.only!.includes(d)) : effect.resendDays;
    const stays = [...(effect.leftDays ?? []), ...(effect.missingDays ?? [])].sort((a, b) => a - b);
    known = { sent: [], notUpdated: [...resend, ...stays].sort((a, b) => a - b), both: [] };
    if (resend.length === 0 || !plan || !stored || !athlete || !effect.toKey) return known;
    const newCopy = stored[effect.toKey]?.workouts || [];

    const plannedWorkouts = withGroupPaces(
      normalizeWorkoutParts({ workouts: newCopy.filter((w) => resend.includes(w.dayOfWeek)) }).workouts,
      stored,
    );
    const target = { id: athlete.id, name: athlete.name || '', garmin_auth: athlete.garmin_auth };
    const provider = resolveWatchProvider(target as never, await appleCandidates(supabase, [target as never]));
    const out = await deliverWeek(provider, {
      supabase,
      athlete: athlete as never,
      plannedWorkouts,
      weekStartDate: effect.weekStart,
      planId: plan.id,
      // A club week never carries pace alarms (see /api/my-watch).
      paceTarget: false,
      from: 'pack-move',
      // The move's own push below already tells them; one notification, not two.
      notify: false,
      cleanDayOnce: true,
      keepUntilSent: true,
    });
    // Refused (another send is running) or failed: nothing new is on the watch, so the push must not say so.
    if (out.status !== 'success') return known;
    // A day that became the coach's meanwhile was skipped by the send itself: their own workout is there, as it should be.
    // The same for a workout that was already run: it stays, and nothing was sent.
    const dates = (out.nothingSent ? [] : out.sentDates)?.map((d) => dowOf(effect.weekStart, d));
    return {
      sent: resend.filter((d) => !dates || dates.includes(d)),
      notUpdated: stays,
      both: (out.oldStays ?? []).map((d) => dowOf(effect.weekStart, d)),
    };
  } catch (err) {
    console.error('pack-move: watch check failed', errorCode(err));
    return known ?? { sent: [], notUpdated: [], both: [], unread: true };
  }
}

/** This week's days that are still ahead, against the pack the runner is in. Days of the week, 0 = Sunday. */
export interface BehindDays {
  /** The watch has another pack's workout, and sending again replaces it. */
  behind: number[];
  /** Not as this pack's week, and sending again changes nothing: another pack's workout on a day this one doesn't run, or a day only this one runs. */
  notUpdated: number[];
  /** false = of at least one day it is not known what the watch has, or its workout never arrived. An empty `behind` then says nothing. */
  known: boolean;
}

/**
 * After a move: which days the watch does not have as the runner's pack. Told by the workout that was delivered, set beside each pack's copy
 * of the week, so it is true for a move of last week and for one with no row in `athlete_group_moves` too. Only where the workout doesn't
 * tell (the week was edited since, two packs that differ in what a watch doesn't show) is it told by when it was delivered: before a
 * move = of the pack they left by it. With neither, the day is not known. `from`: whose workouts the days of `behind` are. Throws when not read.
 */
export async function behindAfterMove(
  supabase: SupabaseServer,
  p: { athleteId: string; toGroupId: string | null; fromDate: string },
): Promise<BehindDays & { from: Map<PaceGroupKey, number[]> }> {
  const weekStart = planWeekStartOf(p.fromDate);
  const [moved, rows, week] = await Promise.all([
    // From the week before: this week's workouts may have been sent before a move of last week.
    supabase.from('athlete_group_moves').select('from_group_id, to_group_id, from_date, created_at').eq('athlete_id', p.athleteId)
      .gte('from_date', addDaysToDateStr(weekStart, -7)).lte('from_date', p.fromDate).order('created_at', { ascending: true }),
    supabase.from('workout_deliveries').select('workout_date, workout_key, workout_data, status, created_at, provider, superseded_at').eq('athlete_id', p.athleteId).in('status', ['success', 'pending'])
      .gte('workout_date', p.fromDate).lte('workout_date', addDaysToDateStr(weekStart, 6)),
    loadWatchEffect(supabase, { ...p, fromGroupId: p.toGroupId }),
  ]);
  if (moved.error ?? rows.error) throw moved.error ?? rows.error;

  type Delivery = { workout_date: string; workout_key: string | null; workout_data: unknown; status: string; created_at: string; provider?: string | null; superseded_at?: string | null };
  // An Apple row that another one took the place of is on no phone any more. A Garmin copy is off only when its row says so.
  const live = ((rows.data ?? []) as Delivery[]).filter((d) => notPackSend(d) && !(d.provider === 'apple' && d.superseded_at));
  // The newest row of each session: the one before it was replaced.
  const newest = new Map<string, Delivery>();
  for (const d of live) {
    const id = `${d.workout_date} ${d.workout_key ?? ''}`;
    const other = newest.get(id);
    if (!other || Date.parse(d.created_at) >= Date.parse(other.created_at)) newest.set(id, d);
  }
  const out = { behind: [] as number[], notUpdated: [] as number[], known: true, from: new Map<PaceGroupKey, number[]>() };
  const { effect, stored, packKey, comingFrom, ownDays } = week;
  // On its way, by a send that has not ended or to a phone that has not taken it: not known yet.
  const onItsWay = [...newest.values()].some((d) => d.status === 'pending');
  // Two copies of one session on Garmin: the earlier one was not taken off, so the new one is not all there is.
  const onGarmin = live.filter((d) => d.status === 'success' && d.provider !== 'apple').map((d) => d.workout_key ?? d.workout_date);
  if (!stored || !ownDays) return { ...out, known: !newest.size };
  out.known = !onItsWay && new Set(onGarmin).size === onGarmin.length;

  const heldOn = (d: number) => [...newest.values()].filter((r) => r.status === 'success' && dowOf(weekStart, r.workout_date) === d);
  /** A day ahead with a workout in their week that never arrived, and that is told in neither list, is not known. */
  const withArrivals = async (week: ParsedWorkout[]) => {
    const theirs = await ownDays();
    const runs = normalizeWorkoutParts({ workouts: week }).workouts.filter(hasSteps);
    for (let d = dowOf(weekStart, p.fromDate); d <= 6; d++) {
      if (theirs.has(d) || out.behind.includes(d) || out.notUpdated.includes(d)) continue;
      if (heldOn(d).length < runs.filter((w) => w.dayOfWeek === d).length) out.known = false;
    }
    return out;
  };
  if (!effect.toKey) return withArrivals((stored as { workouts?: ParsedWorkout[] }).workouts ?? []);
  const toKey = effect.toKey;
  if (!packKey || !comingFrom) return withArrivals(stored[toKey]?.workouts ?? []);

  const packs = (['group1', 'group2', 'group3'] as const).filter((k) => stored[k]);
  const others = new Map<PaceGroupKey, WatchEffect>();
  for (const k of packs) if (k !== toKey) others.set(k, await comingFrom(k));
  const sessions = (k: PaceGroupKey, d: number) => normalizeWorkoutParts({ workouts: stored[k]?.workouts || [] }).workouts.filter((w) => w.dayOfWeek === d && hasSteps(w));
  // A row that says "from where they are to where they are" is a change for Saturday that was taken back.
  const moves = ((moved.data ?? []) as Array<{ from_group_id: string | null; to_group_id: string | null; created_at: string }>).filter((m) => m.from_group_id !== m.to_group_id);

  for (const d of effect.onWatchDays) {
    const differ = [...others].filter(([, e]) => e.resendDays.includes(d) || e.leftDays?.includes(d)).map(([k]) => k);
    if (!differ.length) continue; // one workout for every pack, or a day of their own week
    const held = heldOn(d);
    if (!held.length) continue; // what takes its place is on its way, or nothing does: told below
    const fits = packs.filter((k) => sameBones(held.map((r) => r.workout_data), sessions(k, d)));
    if (fits.length && !fits.some((k) => differ.includes(k))) continue;
    let whose = fits.length && fits.every((k) => differ.includes(k)) ? fits[0] : undefined;
    if (!whose) {
      const at = Math.max(...held.map((r) => Date.parse(r.created_at)));
      const left = moves.find((m) => Date.parse(m.created_at) > at);
      const key = left && packKey(left.from_group_id);
      if (key && differ.includes(key)) whose = key;
    }
    if (whose && others.get(whose)!.resendDays.includes(d)) {
      out.behind.push(d);
      out.from.set(whose, [...(out.from.get(whose) ?? []), d]);
    } else if (whose || !sessions(toKey, d).length) out.notUpdated.push(d);
    else out.known = false;
  }
  for (const e of others.values()) for (const d of e.missingDays ?? []) {
    if (!out.notUpdated.includes(d) && ![...newest.values()].some((r) => dowOf(weekStart, r.workout_date) === d)) out.notUpdated.push(d);
  }
  out.notUpdated.sort((a, b) => a - b);
  return withArrivals(stored[toKey]?.workouts ?? []);
}

/** Are these deliveries, one for one, these workouts? By their steps alone: every pack's watch shows every pack's pace. */
function sameBones(delivered: unknown[], workouts: ParsedWorkout[]): boolean {
  if (delivered.length !== workouts.length) return false;
  const left = workouts.map(bonesOfWorkout);
  return delivered.every((raw) => {
    const bones = bonesOfDelivery(raw);
    const i = bones === null ? -1 : left.findIndex((b) => b.includes(bones));
    if (i >= 0) left.splice(i, 1);
    return i >= 0;
  });
}

/** Sends `behind` and no other day, by the move's own send. Nobody is told: the move said it. */
export async function sendBehindAfterMove(
  supabase: SupabaseServer,
  p: { athleteId: string; toGroupId: string | null; fromDate: string },
): Promise<BehindDays & { sent: number[] }> {
  const before = await behindAfterMove(supabase, p);
  const sent: number[] = [];
  for (const [fromKey, only] of before.from) sent.push(...(await resendIfShapeChanged(supabase, { ...p, fromGroupId: null, fromKey, only })).sent);
  return { sent: sent.sort((a, b) => a - b), behind: before.behind.filter((d) => !sent.includes(d)), notUpdated: before.notUpdated, known: before.known };
}

/**
 * Everything after group_id has been written: the history row (so earlier runs keep
 * their pack), the watch check, and — when it was a coach's move, not the member's
 * own — a push telling them.
 */
export async function afterPackMove(
  supabase: SupabaseServer,
  p: {
    athleteId: string;
    fromGroupId: string | null;
    toGroupId: string | null;
    fromDate: string;
    by: 'coach' | 'self';
    byAthleteId?: string | null;
    /** The history row is already written (the atomic move, migration 326). */
    historyWritten?: boolean;
    /** Send nothing to the watch: the member is not approved. The push then does not claim otherwise. */
    skipWatch?: boolean;
    /** The coach chose not to write to them (`packs_both`). The history, the chats and the watch are as ever. */
    untold?: boolean;
  },
): Promise<void> {
  if (p.fromGroupId === p.toGroupId) return;
  if (!p.historyWritten) await recordPackChange(supabase, p);
  dropPlanCopies(); // the board reads whose paces are theirs with the week
  try {
    const { syncGroupChats } = await import('@/lib/group-chat/server');
    await syncGroupChats(supabase as never, [p.fromGroupId, p.toGroupId], { moved: p.athleteId });
  } catch { /* best-effort: the next chat open re-syncs */ }
  const watch: WatchOutcome = p.skipWatch ? { sent: [], notUpdated: [], both: [] } : await resendIfShapeChanged(supabase, p);
  if (p.by !== 'coach' || p.untold) return;
  if (!p.toGroupId) return tellLeftPack(supabase, p, watch.unread ? null : watch.sent.length > 0);
  // Their own week, this one or the next, has only their own paces in it: not "every pack's pace".
  const personal = watch.unread || !watch.sent.length && (await Promise.all([0, 7]
    .map((n) => personalDeliveryDays(supabase, p.athleteId, addDaysToDateStr(planWeekStartOf(p.fromDate), n))))).some((days) => [...days].some((d) => d >= p.fromDate));
  const quiet = !watch.sent.length && !watch.notUpdated.length && !watch.both.length;
  const words = quiet ? await watchWords(supabase, p.athleteId, p.fromDate, watch.unread) : undefined;
  try {
    const { data: group } = await supabase.from('groups').select('name').eq('id', p.toGroupId).maybeSingle();
    await notifyAthlete({
      athleteId: p.athleteId,
      kind: 'pack_moved',
      actorAthleteId: p.byAthleteId ?? null,
      copy: (locale) => packMovedCopy(locale, { lane: laneOfName(group?.name), resent: watch.sent.length > 0, personal, notUpdated: watch.notUpdated, both: watch.both, watch: words }),
      url: '/dashboard/profile?tab=group', // the pack section, not the profile's top
      tag: 'pack-moved',
    });
  } catch (err) {
    console.error('pack-move: push failed', errorCode(err));
  }
}

/**
 * Behind `pack_move_true_words` (off = the words as before): what the push may say of the watch when nothing was sent.
 * 'none' = no workout of this plan week or the next is on it, or there is no watch; 'unread' = not known. Undefined = the
 * usual words are true. Words only: nothing is sent, and nobody else is told. An unread switch is off.
 */
async function watchWords(supabase: SupabaseServer, athleteId: string, fromDate: string, unread = false): Promise<'none' | 'unread' | undefined> {
  try {
    if (!(await isFeatureEnabled('pack_move_true_words', athleteId, supabase))) return undefined;
  } catch {
    return undefined;
  }
  if (unread) return 'unread';
  try {
    const { data, error } = await supabase.from('workout_deliveries').select('workout_date, workout_key')
      .eq('athlete_id', athleteId).eq('status', 'success')
      .gte('workout_date', fromDate).lte('workout_date', addDaysToDateStr(planWeekStartOf(fromDate), 13));
    if (error) return 'unread';
    return (data || []).some(notPackSend) ? undefined : 'none';
  } catch {
    return 'unread';
  }
}

/** Whether a member taken out of their pack, into no other, is told (A-05). Not somebody removed or whose access was revoked. */
export async function hearsLeftPack(supabase: SupabaseServer, athleteId: string, status: unknown): Promise<boolean> {
  return !['removed', 'inactive'].includes(String(status)) && changeMessagesOn(athleteId, supabase);
}

async function tellLeftPack(supabase: SupabaseServer, p: { athleteId: string; byAthleteId?: string | null }, resent: boolean | null): Promise<void> {
  try {
    const { data: member } = await supabase.from('athletes').select('status').eq('id', p.athleteId).maybeSingle();
    if (!member || !(await hearsLeftPack(supabase, p.athleteId, member.status))) return;
    await notifyAthlete({
      athleteId: p.athleteId, kind: 'pack_moved', actorAthleteId: p.byAthleteId ?? null,
      copy: (locale) => packLeftCopy(locale, { resent }), url: '/dashboard/profile?tab=group', tag: 'pack-moved',
    });
  } catch (err) {
    console.error('pack-move: left-pack push failed', errorCode(err));
  }
}

/**
 * A coach's "from Saturday": nothing changes until the tick applies it, but the
 * member is told now, with the day — and the tick then applies it as their own
 * change, silently, so they are not told twice.
 */
export async function notifyPackScheduled(
  supabase: SupabaseServer,
  p: { athleteId: string; groupId: string; from: string; byAthleteId?: string | null },
): Promise<void> {
  const words = await watchWords(supabase, p.athleteId, israelToday());
  try {
    const { data: group } = await supabase.from('groups').select('name').eq('id', p.groupId).maybeSingle();
    await notifyAthlete({
      athleteId: p.athleteId,
      kind: 'pack_moved',
      actorAthleteId: p.byAthleteId ?? null,
      copy: (locale) => packMovedCopy(locale, {
        lane: laneOfName(group?.name),
        resent: false,
        from: `${Number(p.from.slice(8, 10))}.${Number(p.from.slice(5, 7))}`,
        watch: words,
      }),
      url: '/dashboard/profile?tab=group', // the pack section, not the profile's top
      tag: 'pack-moved',
    });
  } catch (err) {
    console.error('pack-move: scheduled push failed', errorCode(err));
  }
}
