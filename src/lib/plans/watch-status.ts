import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { changeOn } from '@/lib/garmin/account-change';
import { EARLIER_ACCOUNT, onEarlierAccount } from '@/lib/garmin/earlier-account';
import { packDays, planKeys } from '@/lib/plans/pack-copies';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { packReaders } from '@/lib/plans/pack-key';
import { splitGivenPlans, type GivenPlanRow } from '@/lib/plans/given-plan';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { approvedForWatch } from '@/lib/watch/approved';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { appleCandidates } from '@/lib/watch';
import { datesLeft, onEarlierOnly } from '@/lib/watch/session-day';

// Where a week's send to the watches stands, runner by runner and day by day (mockup
// watch-send-next, C3): the planner's tracking. Read from workout_deliveries for the plan —
// push-week writes a 'pending' row per session as Garmin takes it, promotes the batch to
// 'success' after the read-back, and writes one 'failed' row (dated the week's Sunday) when
// an athlete's delivery fails.

export type DayCell = 'ok' | 'sending' | 'waiting' | 'failed' | 'none';
export type RunnerWeekState = 'ok' | 'sending' | 'waiting' | 'failed';

export interface PlanRunner {
  athleteId: string;
  name: string;
  pack: 0 | 1 | 2;
  /** Sunday → Saturday. */
  days: DayCell[];
  state: RunnerWeekState;
  /**
   * 0 = Sunday: Apple days that passed and no confirmation came from the watch. Not "done" and not "failed": not known.
   * `days` and `state` keep 'waiting' for them, since an installed app reads a state it does not know as "sent".
   */
  unconfirmed?: number[];
  error: string | null;
  /** Confirmed sessions / sessions sent. */
  ok: number;
  total: number;
  at: string | null;
}

export interface PlanWatchStatus {
  runners: PlanRunner[];
  /** Active runners with nothing to receive a workout on. Not somebody waiting for approval, nor one with no club week. */
  noWatch: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2 }>;
  /** The club's send would take them, Garmin is connected, and this week was never sent to them (they joined after it). */
  notSent: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2 }>;
  /** The first pack's days; each runner is judged by their own pack's. */
  planDays: number[];
  /** Something of the plan reached a watch (the test of lib/watch/delivered). */
  delivered: boolean;
  /** The runners have the week: published, or a draft saved over one they were given. null = not read. */
  given: boolean | null;
}

interface Row { athlete_id: string; plan_id?: string | null; workout_key?: string | null; workout_date: string; status: string; garmin_workout_id: string | null; provider?: string | null; device_confirmed_at?: string | null; superseded_at?: string | null; error_message: string | null; created_at: string }

const PACK: Record<PaceGroupKey, 0 | 1 | 2> = { group1: 0, group2: 1, group3: 2 };

/**
 * Pure: one runner's rows → their week. `keys`: the plan's sessions, given only when garmin_account_change is on. Then a
 * session that is only on a Garmin account they have left did not arrive, on the day it was sent to: the day and the week failed.
 * `today` (Israel): names the Apple days before it that were never confirmed.
 */
export function runnerWeek(rows: Row[], weekStart: string, planDays: number[], keys?: ReadonlySet<string>, today?: string): Omit<PlanRunner, 'athleteId' | 'name' | 'pack'> {
  const live = rows.filter((r) => !r.superseded_at);
  const lastFailed = live.filter((r) => r.status === 'failed' && !(keys && onEarlierAccount(r))).sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1) ?? null;
  const sessionRows = live.filter((r) => r.status !== 'failed');
  const lastWork = sessionRows.map((r) => r.created_at).sort().at(-1) ?? null;
  // A failure newer than every session row is the latest attempt's outcome.
  const failedNow = !!lastFailed && (!lastWork || lastFailed.created_at > lastWork);
  const lost = keys ? [...onEarlierOnly(live, keys, (r) => r.status !== 'failed').values()] : [];
  const lostDays = new Set(lost.map((r) => r.workout_date));
  // The day a session left for another one was not refused: the session is there, on its new day.
  const left = datesLeft(lost.length ? live.map((r) => (lost.includes(r) ? { ...r, status: 'success' } : r)) : live);
  const days: DayCell[] = Array.from({ length: 7 }, (_, d) => {
    const date = addDaysToDateStr(weekStart, d);
    const mine = sessionRows.filter((r) => r.workout_date === date);
    if (mine.some((r) => r.provider === 'apple')) return mine.some((r) => r.device_confirmed_at) ? 'ok' : 'waiting';
    if (lostDays.has(date)) return !failedNow && mine.some((r) => r.status !== 'success') ? 'sending' : 'failed';
    if (mine.some((r) => r.status === 'success')) return 'ok';
    if (mine.length) return failedNow ? 'failed' : 'sending';
    return planDays.includes(d) && failedNow && !left.has(date) ? 'failed' : 'none';
  });
  const sent = days.filter((c) => c !== 'none');
  const ok = sent.filter((c) => c === 'ok').length;
  const state: RunnerWeekState = failedNow ? 'failed' : sent.some((c) => c === 'sending') ? 'sending' : lost.length ? 'failed' : sent.some((c) => c === 'waiting') ? 'waiting' : 'ok';
  // Only an Apple day is ever 'waiting'. A confirmation that comes later turns the day to 'ok'.
  const unconfirmed = today ? days.flatMap((c, d) => (c === 'waiting' && addDaysToDateStr(weekStart, d) < today ? [d] : [])) : [];
  return { days, state, ...(unconfirmed.length ? { unconfirmed } : {}), error: failedNow ? lastFailed!.error_message : state === 'failed' ? EARLIER_ACCOUNT : null, ok, total: sent.length, at: failedNow ? lastFailed!.created_at : lastWork };
}

/** Throws when anything it counts by could not be read: "not read" is not "nobody". */
export async function planWatchStatus(planId: string, weekStart: string): Promise<PlanWatchStatus> {
  const db = createServerClient();
  const [{ data: plan, error: planError }, rows, { data: members, error: membersError }, { keyOf, clubPackOf }] = await Promise.all([
    db.from('weekly_plans').select('id, status, week_start_date, parsed_workouts, athlete_id').eq('id', planId).maybeSingle(),
    fetchAllRows<Row>((from, to) => db.from('workout_deliveries')
      .select('athlete_id, plan_id, workout_key, workout_date, status, garmin_workout_id, provider, device_confirmed_at, superseded_at, error_message, created_at')
      .eq('plan_id', planId).order('id').range(from, to) as never),
    db.from('athletes').select('id, name, garmin_auth:has_garmin, group_id').eq('coach_id', COACH_ID).eq('status', 'active'),
    packReaders(db),
  ]);
  if (planError) throw planError;
  if (membersError) throw membersError;
  const days = packDays(plan);
  const today = israelToday();
  const keys = rows.some(onEarlierAccount) && (await changeOn(db)) ? planKeys(plan) : undefined;
  const all = (members || []) as Array<{ id: string; name: string | null; garmin_auth?: unknown; group_id?: string | null }>;
  const pack = (gid?: string | null) => PACK[keyOf(gid)] ?? 1;
  const apple = await appleCandidates(db, all.map((a) => ({ id: a.id, name: a.name || '', garmin_auth: a.garmin_auth })) as never, { orThrow: true });
  const byId = new Map(all.map((a) => [a.id, a]));
  // Who left the club keeps their rows, and is nobody the coach waits for.
  const ids = [...new Set(rows.map((r) => r.athlete_id))].filter((id) => byId.has(id));
  const named = (list: typeof all) => list.map((a) => ({ athleteId: a.id, name: a.name || '', pack: pack(a.group_id) }))
    .sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name));
  // Never sent to: only for the club's week, and only people its send takes.
  const seen = new Set(ids);
  const waiting = plan && !plan.athlete_id ? all.filter((a) => a.garmin_auth && !seen.has(a.id) && clubPackOf(a.group_id) && days.of(keyOf(a.group_id)).length) : [];
  const bare = all.filter((a) => !a.garmin_auth && !apple.has(a.id));
  const asked = [...waiting, ...bare].map((a) => a.id);
  const [mayGet, noClubWeek] = await Promise.all([approvedForWatch(db, asked, { orThrow: true }), noClubWeekIds(db, [...new Set([...asked, ...ids])])]);
  const theirs = (a: { id: string }) => mayGet.has(a.id) && !noClubWeek.has(a.id);
  // The club's week that did not reach somebody who is not to have it is nothing to send again.
  const notTheirs = (r: PlanRunner) => r.state === 'failed' && !plan?.athlete_id && noClubWeek.has(r.athleteId);
  const split = plan ? await splitGivenPlans(db, [plan as GivenPlanRow]) : null;
  return {
    delivered: rows.some((r) => r.status === 'success'),
    given: !split ? false : split.unread.length ? null : split.given.length > 0,
    planDays: days.of('group1'),
    notSent: named(waiting.filter(theirs)),
    runners: ids.map((id) => ({
      athleteId: id, name: byId.get(id)?.name || '', pack: pack(byId.get(id)?.group_id),
      ...runnerWeek(rows.filter((r) => r.athlete_id === id), weekStart, days.of(keyOf(byId.get(id)?.group_id)), keys, today),
    })).filter((r) => !notTheirs(r)).sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name)),
    noWatch: named(bare.filter(theirs)),
  };
}
