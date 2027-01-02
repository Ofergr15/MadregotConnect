import { errorCode } from '@/lib/errors/swallowed';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { changeOn } from '@/lib/garmin/account-change';
import { INTERRUPTED, STALE_MS } from '@/lib/day-session/watch-status';
import { EARLIER_ACCOUNT, onEarlierAccount } from '@/lib/garmin/earlier-account';
import { packDays, packSessions, planKeys, type PlannedSession } from '@/lib/plans/pack-copies';
import type { PaceGroupKey } from '@/lib/plans/pace-group';
import { packReaders } from '@/lib/plans/pack-key';
import { splitGivenPlans, type GivenPlanRow } from '@/lib/plans/given-plan';
import { noClubWeekIds } from '@/lib/plans/scope-server';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { approvedForWatch } from '@/lib/watch/approved';
import { onEasyWeek } from '@/lib/watch/easy-hold';
import { markStops, monitorOnlyOf } from '@/lib/watch/monitor-only';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { appleCandidates } from '@/lib/watch';
import { firstOpenDay } from '@/lib/watch/local-day';
import { datesLeft, onEarlierOnly } from '@/lib/watch/session-day';
import { readSetting } from '@/lib/week-setup/server';
import { WATCH_RESULTS_KEY, choseNot, type WatchResultsStore } from '@/lib/week-setup/watch-results';

// Where a week's send to the watches stands, runner by runner and day by day (mockup
// watch-send-next, C3): the planner's tracking. Read from workout_deliveries for the plan —
// push-week writes a 'pending' row per session as Garmin takes it, promotes the batch to
// 'success' after the read-back, and writes one 'failed' row (dated the week's Sunday) when
// an athlete's delivery fails. A send that was cut off leaves its 'pending' rows, and nothing closes
// them but the next send of the day: past STALE_MS they read as failed. Each row is stamped as its
// own workout is created, and a route that sends lives 300 s at most, so a live send never has one that old.

export type DayCell = 'ok' | 'sending' | 'waiting' | 'failed' | 'none';
export type RunnerWeekState = 'ok' | 'sending' | 'waiting' | 'failed';

export interface PlanRunner {
  athleteId: string;
  name: string;
  pack: 0 | 1 | 2;
  /** Whose `pack` is 2 and who is in the fourth pack: it runs pack 3's list, and the installed apps know three. */
  fourth?: true;
  /** Sunday → Saturday. */
  days: DayCell[];
  state: RunnerWeekState;
  /**
   * 0 = Sunday: Apple days that passed and no confirmation came from the watch. Not "done" and not "failed": not known.
   * `days` and `state` keep 'waiting' for them, since an installed app reads a state it does not know as "sent".
   */
  unconfirmed?: number[];
  /**
   * 0 = Sunday: days that are over, whose send was cut off or failed. They stay 'failed' in `days`, and no send can change
   * them any more, so `state`, `error`, `ok` and `total` are of the other days.
   */
  passedFailed?: number[];
  /**
   * 0 = Sunday: days that can still be sent, with a workout of their pack's week that was never sent to them. A send that was
   * killed between two days leaves this, and so does a workout added since: which one is not known, so `state` says nothing of it.
   */
  missing?: number[];
  /** 0 = Sunday: days that read 'ok' and hold an earlier version. Only from lib/watch/older-version.ts, with its switch on. Absent: not known. */
  olderDays?: number[];
  error: string | null;
  /** Confirmed days / days sent, without `passedFailed`. */
  ok: number;
  total: number;
  at: string | null;
}

export interface PlanWatchStatus {
  runners: PlanRunner[];
  /** Active runners with nothing to receive a workout on. Not somebody waiting for approval, nor one with no club week. */
  noWatch: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true }>;
  /** The club's send would take them, Garmin is connected, and this week was never sent to them (they joined after it). */
  notSent: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true }>;
  /** Marked "monitoring only" (lib/watch/monitor-only.ts), and this week is not on their watch: on purpose, so in no other list. Absent: nobody. */
  monitorOnly?: Array<{ athleteId: string; name: string; pack: 0 | 1 | 2; fourth?: true }>;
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
 * `now`: a Garmin session still 'pending' STALE_MS after its row was written was cut off, and its day failed. Not given = no limit.
 * `open`: the first day a send still takes (lib/watch/local-day). A day before it that failed is named and does not decide the week.
 * `due`: the workouts of their own pack's week. Then a workout that failed is seen beside another one of its day that arrived.
 * `noteCounts`: may the note of a failed send of that day (it names no workout) stand for one that is not there? Not given = yes.
 */
export function runnerWeek(rows: Row[], weekStart: string, planDays: number[], keys?: ReadonlySet<string>, today?: string, now?: number, { open, due, noteCounts = () => true }: { open?: string; due?: PlannedSession[]; noteCounts?: (day: number) => boolean } = {}): Omit<PlanRunner, 'athleteId' | 'name' | 'pack'> {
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
  const cut = (r: Row) => now !== undefined && r.status === 'pending' && r.provider !== 'apple' && now - Date.parse(r.created_at) > STALE_MS;
  const standing = new Set(sessionRows.map((r) => r.workout_key));
  const planned = due && new Set(due.map((x) => x.key));
  const absent = (due ?? []).filter((x) => !standing.has(x.key) && !lost.some((r) => r.workout_key === x.key));
  // Why a workout of this date is not there: its own failed row, or the note of a send that failed on the day.
  // The note says nothing beside rows that do not say which workout they are.
  const byName = (date: string) => sessionRows.every((r) => r.workout_date !== date || r.workout_key);
  const refusals = (date: string, d: number) => live.filter((r) => r.status === 'failed' && !onEarlierAccount(r) && r.workout_date === date
    && absent.some((x) => (r.workout_key ? x.key === r.workout_key : !r.garmin_workout_id && x.day === d && noteCounts(d) && byName(date))));
  /** What is left here of a workout that arrived on another day since: the copy Garmin would not delete when it was moved. */
  const movedOn = (r: Row) => r.status === 'pending' && (failedNow || cut(r)) && !!r.workout_key
    && sessionRows.some((x) => x.status === 'success' && x.workout_key === r.workout_key && x.workout_date !== r.workout_date && x.created_at > r.created_at);
  /** A day is as its worst workout. Two rows of one workout are one: an earlier copy that stands and a new one beside it. */
  const garminDay = (mine: Row[], refused: boolean): DayCell => {
    const byKey = new Map<string, Row[]>();
    // A row that doesn't say which workout it is could be any of them: then the day is one, as before.
    const told = mine.every((r) => r.workout_key);
    for (const r of mine) { const k = told ? r.workout_key! : ''; byKey.set(k, [...(byKey.get(k) ?? []), r]); }
    const groups = [...byKey].map(([key, rs]) => ({ key, cell: (rs.some((r) => r.status === 'success') ? 'ok' : failedNow || rs.every(cut) ? 'failed' : 'sending') as DayCell }));
    // Beside one that arrived, what was left of a workout that is not in their week any more is nothing to send again.
    const some = groups.some((g) => g.cell === 'ok');
    const cells = groups.filter((g) => g.cell === 'ok' || !some || !planned || planned.has(g.key)).map((g) => g.cell);
    return cells.includes('sending') ? 'sending' : refused || cells.includes('failed') ? 'failed' : 'ok';
  };
  const days: DayCell[] = Array.from({ length: 7 }, (_, d) => {
    const date = addDaysToDateStr(weekStart, d);
    const mine = sessionRows.filter((r) => r.workout_date === date);
    if (mine.some((r) => r.provider === 'apple')) return mine.some((r) => r.device_confirmed_at) ? 'ok' : 'waiting';
    if (lostDays.has(date)) return !failedNow && mine.some((r) => r.status !== 'success' && !cut(r)) ? 'sending' : 'failed';
    const here = mine.filter((r) => !movedOn(r));
    if (here.length) return garminDay(here, refusals(date, d).length > 0);
    return planDays.includes(d) && failedNow && !left.has(date) ? 'failed' : 'none';
  });
  const dateOf = (d: number) => addDaysToDateStr(weekStart, d);
  // A day with a row of a workout their week does not know may hold this one under its former key: not known to be missing.
  const notSent = open === undefined || failedNow ? [] : [...new Set(absent.map((x) => x.day))].sort((a, b) => a - b)
    .filter((d) => days[d] !== 'failed' && dateOf(d) >= open && !left.has(dateOf(d)) && !lostDays.has(dateOf(d)) && !sessionRows.some((r) => r.workout_date === dateOf(d) && !(r.workout_key && planned?.has(r.workout_key))));
  const passedFailed = open === undefined || failedNow ? [] : days.flatMap((c, d) => (c === 'failed' && dateOf(d) < open && !lostDays.has(dateOf(d)) ? [d] : []));
  // The last thing sent to them was cut off, and days it did not get to can still go: that is for the coach to send again.
  const newest = sessionRows.filter((r) => r.created_at === lastWork);
  const halfWay = notSent.length > 0 && newest.length > 0 && newest.every(cut);
  const counted = days.map((c, d) => (passedFailed.includes(d) ? 'none' : c)).filter((c) => c !== 'none');
  const ok = counted.filter((c) => c === 'ok').length;
  const state: RunnerWeekState = failedNow ? 'failed' : counted.includes('sending') ? 'sending' : lost.length || halfWay || counted.includes('failed') ? 'failed' : counted.includes('waiting') ? 'waiting' : 'ok';
  // While a send runs, what it has not come to yet is not missing.
  const missing = state === 'sending' ? [] : notSent;
  // Only an Apple day is ever 'waiting'. A confirmation that comes later turns the day to 'ok'.
  const unconfirmed = today ? days.flatMap((c, d) => (c === 'waiting' && dateOf(d) < today ? [d] : [])) : [];
  const why = () => {
    if (failedNow) return lastFailed!.error_message;
    if (state !== 'failed') return null;
    if (lost.length) return EARLIER_ACCOUNT;
    const refused = days.flatMap((c, d) => (c === 'failed' && !passedFailed.includes(d) ? refusals(dateOf(d), d) : []));
    // The note of the failed send holds Garmin's answer; a row of a copy that was taken off for it does not.
    return (refused.find((r) => !r.garmin_workout_id) ?? refused[0])?.error_message ?? INTERRUPTED;
  };
  return {
    days, state, ...(unconfirmed.length ? { unconfirmed } : {}), ...(passedFailed.length ? { passedFailed } : {}), ...(missing.length ? { missing } : {}),
    error: why(), ok, total: counted.length, at: failedNow ? lastFailed!.created_at : lastWork,
  };
}

/**
 * The runners as they are, without the `missing` days that are so on purpose: a day the coach sent the week without, a week of
 * which only some days were sent, and everything of a runner who has no club week, or a week of their own beside it.
 * Not read = nothing is called missing. Read only when somebody has one.
 */
async function knownMissing(db: ReturnType<typeof createServerClient>, readStore: () => Promise<WatchResultsStore>, runners: PlanRunner[], weekStart: string, club: boolean, noClubWeek: ReadonlySet<string>): Promise<PlanRunner[]> {
  const ids = runners.filter((r) => r.missing).map((r) => r.athleteId);
  if (!ids.length) return runners;
  const without = ({ missing: _missing, ...r }: PlanRunner): PlanRunner => r;
  try {
    const [store, own] = await Promise.all([
      readStore(),
      club ? db.from('weekly_plans').select('athlete_id').in('athlete_id', ids).eq('week_start_date', weekStart) : { data: [], error: null },
    ]);
    if (own.error) throw own.error;
    const theirOwn = new Set([...(club ? noClubWeek : []), ...((own.data || []) as Array<{ athlete_id: string }>).map((p) => p.athlete_id)]);
    return runners.map((r) => {
      if (!r.missing) return r;
      const missing = theirOwn.has(r.athleteId) ? [] : r.missing.filter((d) => !club || !choseNot(store[weekStart], r.athleteId, d));
      return missing.length ? { ...r, missing } : without(r);
    });
  } catch (err) {
    console.error('[plans/watch-status] why a day is missing was not read:', errorCode(err));
    return runners.map((r) => (r.missing ? without(r) : r));
  }
}

/** Throws when anything it counts by could not be read: "not read" is not "nobody". */
export async function planWatchStatus(planId: string, weekStart: string): Promise<PlanWatchStatus> {
  const db = createServerClient();
  const [{ data: plan, error: planError }, rows, { data: members, error: membersError }, { keyOf, clubPackOf, isFourth }] = await Promise.all([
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
  const sessions = packSessions(plan);
  const open = firstOpenDay();
  const today = israelToday();
  const now = Date.now();
  const keys = rows.some(onEarlierAccount) && (await changeOn(db)) ? planKeys(plan) : undefined;
  const all = (members || []) as Array<{ id: string; name: string | null; garmin_auth?: unknown; group_id?: string | null }>;
  const packFields = (gid?: string | null) => ({ pack: PACK[keyOf(gid)] ?? 1, ...(isFourth(gid) ? { fourth: true as const } : {}) });
  const apple = await appleCandidates(db, all.map((a) => ({ id: a.id, name: a.name || '', garmin_auth: a.garmin_auth })) as never, { orThrow: true });
  const byId = new Map(all.map((a) => [a.id, a]));
  // Who left the club keeps their rows, and is nobody the coach waits for.
  const ids = [...new Set(rows.map((r) => r.athlete_id))].filter((id) => byId.has(id));
  const named = (list: typeof all) => list.map((a) => ({ athleteId: a.id, name: a.name || '', ...packFields(a.group_id) }))
    .sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name));
  // Never sent to: only for the club's week, and only people its send takes.
  const seen = new Set(ids);
  const waiting = plan && !plan.athlete_id ? all.filter((a) => a.garmin_auth && !seen.has(a.id) && clubPackOf(a.group_id) && days.of(keyOf(a.group_id)).length) : [];
  const bare = all.filter((a) => !a.garmin_auth && !apple.has(a.id));
  const asked = [...waiting, ...bare].map((a) => a.id);
  const [mayGet, noClubWeek, marked, easy] = await Promise.all([approvedForWatch(db, asked, { orThrow: true }), noClubWeekIds(db, [...new Set([...asked, ...ids])]),
    markStops(plan?.athlete_id ? 'personal' : 'club') ? monitorOnlyOf(db, [...new Set([...asked, ...ids])]) : new Set<string>(),
    // The club's week is not theirs to get (lib/watch/easy-hold.ts): neither waited for nor failed, and in no list.
    plan?.athlete_id ? new Set<string>() : onEasyWeek(db, [...new Set([...asked, ...ids])], addDaysToDateStr(weekStart, 6))]);
  const theirs = (a: { id: string }) => mayGet.has(a.id) && !noClubWeek.has(a.id) && !easy.has(a.id);
  // The club's week that did not reach somebody who is not to have it is nothing to send again.
  const notTheirs = (r: PlanRunner) => r.state === 'failed' && !plan?.athlete_id && noClubWeek.has(r.athleteId);
  const easyLeft = (r: PlanRunner) => easy.has(r.athleteId) && (r.state === 'failed' || !!r.missing);
  let store: Promise<WatchResultsStore> | undefined;
  const readStore = () => (store ??= readSetting<WatchResultsStore>(db, WATCH_RESULTS_KEY, {}));
  // A workout the coach left out of the day is not what a failed send of the day refused. Not read = no note counts.
  const isNote = (r: Row) => r.status === 'failed' && !r.workout_key && !r.garmin_workout_id;
  const club = !plan?.athlete_id;
  const record = club && rows.some(isNote) ? await readStore().then((all) => ({ week: all[weekStart] }), (err) => { console.error('[plans/watch-status] what was left out was not read:', errorCode(err)); return null; }) : undefined;
  const noteCounts = (id: string) => (day: number) => !club || (!!record && !choseNot(record.week, id, day));
  const split = plan ? await splitGivenPlans(db, [plan as GivenPlanRow]) : null;
  const runners = await knownMissing(db, readStore, ids.map((id) => ({
      athleteId: id, name: byId.get(id)?.name || '', ...packFields(byId.get(id)?.group_id),
      ...runnerWeek(rows.filter((r) => r.athlete_id === id), weekStart, days.of(keyOf(byId.get(id)?.group_id)), keys, today, now, { open, due: sessions(keyOf(byId.get(id)?.group_id)), noteCounts: noteCounts(id) }),
    })).filter((r) => !notTheirs(r) && !easyLeft(r)).sort((a, b) => a.pack - b.pack || a.name.localeCompare(b.name)), weekStart, club, noClubWeek);
  // What arrived before the mark is told as it is; what did not is nothing to send again.
  const held = new Set([...waiting.filter(theirs).map((a) => a.id), ...runners.filter((r) => r.state === 'failed' || r.missing).map((r) => r.athleteId)].filter((id) => marked.has(id)));
  return {
    delivered: rows.some((r) => r.status === 'success'),
    given: !split ? false : split.unread.length ? null : split.given.length > 0,
    planDays: days.of('group1'),
    notSent: named(waiting.filter((a) => theirs(a) && !held.has(a.id))),
    ...(held.size ? { monitorOnly: named(all.filter((a) => held.has(a.id))) } : {}),
    runners: runners.filter((r) => !held.has(r.athleteId)),
    noWatch: named(bare.filter(theirs)),
  };
}
