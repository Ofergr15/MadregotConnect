import { createServerClient } from '@/lib/supabase/server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { COACH_ID } from '@/lib/constants';
import { changeOn } from '@/lib/garmin/account-change';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { packDays, planKeys } from '@/lib/plans/pack-copies';
import { packKeyReader } from '@/lib/plans/pack-key';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { extractWorkouts, hasSteps } from '@/lib/plans/workout-parsing';
import { shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { addDaysToDateStr } from '@/lib/utils';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { isManualPlan, YouthNotRead, youthReaders } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { chooseOwnPlan, weeksByHandOf } from './own-plan';
import { needsPack } from './needs-pack';
import { onEasyWeek } from './easy-hold';
import { markStops, monitorOnlyOf } from './monitor-only';
import { ownRestDays } from './own-rest-days';
import { notPackSend } from './pack-row';
import { movedFrom, onEarlierOnly } from './session-day';

// "What should be on this runner's watch this week and is not" (mockup watch-send-next, A1–A6)
// — the one answer behind the feed's "השבוע בשעון" card, the 20:00 reminder and the send
// after a reconnect.
//
// What counts as EXPECTED is what the club actually sent, never what the plan merely holds:
//   · a week written for this runner (academy, by hand; lib/watch/own-plan.ts), when it was given
//     to them: its days, and never the club's. A week only part of which was sent counts whole
//     when a send of it failed, or when the runner has no watch to hold it (and on a reconnect);
//   · otherwise the club week's days from today on, once the coach has sent that week to the watches
//     (any runner holds a confirmed delivery of it) — before that nobody is "missing" anything;
//   · a one-day session's date, when this runner was among the people it was sent to
//     (lib/day-session/watch.ts writes a row per runner it targets) and it is still published. Only the session itself, or a
//     workout of the runner's own week, counts as delivered there: the club's of that date is another one.
// A rest day of the runner's OWN published week expects nothing: the sender keeps other workouts off it.
// An academy-only trainee and a youth have no club days of either kind.
// MISSING = expected − dates with a confirmed delivery for this runner. A session put on another day for them
// (it keeps its key, session-day.ts) is delivered for its own day of the plan too, unless another session of that day failed.
// When it is only on a Garmin account they have left (garmin_account_change), the day it was put on is the one it is due on.
// A day of several workouts of which only some arrived is still missing (`partDelivered`).

type Db = ReturnType<typeof createServerClient>;

/** 'not_sent': the watch is connected and no send to this runner was tried (e.g. they joined after the club's send). */
export type MissingReason = 'disconnected' | 'failed' | 'not_sent';

export interface MissingOnWatch {
  /** The days that should be on the watch from today on, oldest first. */
  expected: string[];
  /** Of those, the ones that are not. */
  missing: string[];
  /** Null when nothing is missing. */
  reason: MissingReason | null;
  /** Something the runner can fix (reconnect) — what the 20:00 reminder is for. */
  fixable: boolean;
}

export interface MissingInput {
  today: string;
  weekStart: string;
  /** Days of week (0 = Sunday) holding a session in the runner's week. */
  planDays: number[];
  /** That week was sent (the club's: somebody holds a confirmed delivery of it). */
  clubSent: boolean;
  /** One-day session dates this runner was sent. */
  dayDates: string[];
  /** One-day dates still on the way for them (queued/sending) — not missing yet. */
  dayInFlight: string[];
  /** Dates with a confirmed delivery for this runner. */
  delivered: string[];
  garminConnected: boolean;
  /** A send to this runner was tried and is not confirmed (failed, or never finished). */
  tried?: boolean;
  /** The newest failure message for this runner this week, if any. */
  lastError: string | null;
}

/** Pure: the rule above. */
export function missingFrom(i: MissingInput): MissingOnWatch {
  const weekEnd = addDaysToDateStr(i.weekStart, 6);
  const planDates = i.clubSent ? i.planDays.map((d) => addDaysToDateStr(i.weekStart, d)) : [];
  const expected = [...new Set([...planDates, ...i.dayDates])]
    .filter((d) => d >= i.today && d <= weekEnd)
    .sort();
  const got = new Set(i.delivered);
  const flying = new Set(i.dayInFlight);
  const missing = expected.filter((d) => !got.has(d) && !flying.has(d));
  if (!missing.length) return { expected, missing, reason: null, fixable: false };
  const reason: MissingReason = !i.garminConnected ? 'disconnected' : i.tried || i.lastError ? 'failed' : 'not_sent';
  return { expected, missing, reason, fixable: reason === 'disconnected' || shouldTellAthlete(i.lastError ?? undefined) };
}

interface Row { athlete_id: string; plan_id: string | null; workout_date: string; workout_key: string | null; status: string; error_message: string | null; workout_data: Record<string, unknown> | null; created_at: string }

interface PlanRow { id: string; parsed_workouts: unknown; status: string; athlete_id: string | null; week_start_date: string }

/** The week's plans that were given to somebody: the club's, and these runners' own. */
async function weekPlans(db: Db, weekStart: string, athleteIds: string[], orThrow = false) {
  const cols = 'id, parsed_workouts, status, athlete_id, week_start_date';
  const [{ data: club, error: clubError }, { data: own, error: ownError }] = await Promise.all([
    db.from('weekly_plans').select(cols)
      .eq('coach_id', COACH_ID).eq('week_start_date', weekStart).is('athlete_id', null)
      .order('status', { ascending: false }).limit(1).maybeSingle(),
    db.from('weekly_plans').select(cols)
      .eq('coach_id', COACH_ID).eq('week_start_date', weekStart).in('athlete_id', athleteIds)
      .order('created_at', { ascending: false }),
  ]);
  const split = await splitGivenPlans(db, [...((own || []) as PlanRow[]), ...(club ? [club as PlanRow] : [])]);
  const failed = { own: !!ownError, club: !!clubError };
  // A week by hand nobody can tell apart (`unclear`) is no failed read: it is not known for its own runner (own-plan.ts), and the others get their answer.
  if (orThrow && (ownError || clubError || split.allFailed || split.unread.some((p) => !p.athlete_id || (isManualPlan(p) && !split.unclear?.includes(p))))) throw new Error('the weeks of the runners could not be read');
  // Whether the club's week went out to the watches.
  const clubId = split.given.find((p) => !p.athlete_id)?.id;
  if (!clubId) return { split, failed, clubSent: false };
  const { data: one, error: oneError } = await db.from('workout_deliveries').select('id').eq('plan_id', clubId).eq('status', 'success').limit(1);
  if (orThrow && oneError) throw new Error('whether the week was sent could not be read');
  return { split, failed, clubSent: (one || []).length > 0 };
}

/** How many workouts the plan has on a day. A week stored per pack: the least any pack has that day. */
function sessionsOn(plan: PlanRow, dow: number): number {
  const stored = plan.parsed_workouts as Record<string, { workouts?: ParsedWorkout[] } | undefined> | null;
  const packs = ['group1', 'group2', 'group3'].map((k) => stored?.[k]?.workouts).filter(Array.isArray) as ParsedWorkout[][];
  const lists = packs.length ? packs : [extractWorkouts(plan.parsed_workouts)];
  const counts = lists.map((l) => l.filter((w) => w.dayOfWeek === dow && hasSteps(w)).length).filter(Boolean);
  return counts.length ? Math.min(...counts) : 0;
}

/**
 * Days with several workouts of which only some arrived: such a day is not delivered. Known by the row of
 * the one that failed; and with no watch connected (or on a reconnect) by the count, since a send to
 * somebody with no watch leaves no row at all. `there`: the runner's rows that stand. `leftDay`: the day of the plan a row's
 * session left for the one it is on; a moved session answers for its own day, and not for the day it was put on.
 */
function partDelivered(plan: PlanRow, days: number[], rows: Row[], there: Row[], leftDay: (r: Row) => string | null, weekStart: string, whole: boolean): Set<string> {
  const ofPlan = (r: Row) => r.plan_id === plan.id;
  return new Set(days.map((dow) => addDaysToDateStr(weekStart, dow)).filter((date, i) => {
    const planned = sessionsOn(plan, days[i]);
    const arrived = new Set(there.filter((r) => ofPlan(r) && (leftDay(r) ?? r.workout_date) === date).map((r) => r.workout_key ?? r));
    if (planned < 2 || !arrived.size || arrived.size >= planned) return false;
    return whole || rows.some((r) => ofPlan(r) && r.workout_date === date && r.status === 'failed' && !!r.workout_key && !arrived.has(r.workout_key) && !leftDay(r));
  }));
}

/** The days of a runner's own week a watch should hold: see the head of the file. */
function ownDays(plan: PlanRow, days: number[], kind: 'academy' | 'manual', rows: Row[], o: { clubSent: boolean; whole: boolean }): number[] {
  const failed = rows.some((r) => r.plan_id === plan.id && r.status === 'failed');
  // A week written by hand carries the club's days too, and stays 'draft' (lib/plans/given-plan.ts).
  if (o.whole || failed || (kind === 'manual' ? o.clubSent : plan.status === 'pushed')) return days;
  return [];
}

const dowOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
const isDayRow = (r: Row) => !r.plan_id && !!r.workout_key?.startsWith('day:');

/**
 * Which of these dates still have a published one-day session. One taken back or deleted leaves its
 * delivery rows behind, and nobody will ever send it: the date is the week's again. Not read: they all
 * count, as the rows say (or throws, with `orThrow`).
 */
async function publishedSessions(db: Db, dates: string[], orThrow = false): Promise<(date: string) => boolean> {
  if (!dates.length) return () => false;
  const { data, error } = await db.from('day_sessions').select('session_date').in('session_date', dates).not('published_at', 'is', null);
  if (error && orThrow) throw new Error('the one-day sessions could not be read');
  if (error) return () => true;
  const published = new Set(((data || []) as Array<{ session_date: string }>).map((s) => s.session_date));
  return (date) => published.has(date);
}

export interface MissingForRunner extends MissingOnWatch {
  /** Marked "monitoring only" (monitor-only.ts): nothing is to go to their watch, so nothing is expected on it and nothing is missing. */
  monitorOnly?: true;
  /** The dates of a week written for this runner: their session is that week's, not a one-day one. */
  ownDates: string[];
}

/**
 * The answer for many runners at once — one read of the week's plans and one of the deliveries.
 * `reconnected`: the watch was just connected, so everything given to the runner is due on it.
 * Throws when the packs train on different days and whose pack this is can't be read: another pack's days are a wrong answer.
 * `orThrow`: a failure in one of these reads throws: the runner's own screen and the 20:00 reminder. Without it (a reconnect)
 * nothing is missing when the weeks or the deliveries were not read.
 */
export async function missingForAthletes(
  athletes: Array<{ id: string; garmin_auth?: unknown; is_academy?: boolean | null; group_id?: string | null }>,
  weekStart: string,
  today: string,
  db: Db = createServerClient(),
  opts: { reconnected?: boolean; orThrow?: boolean } = {},
): Promise<Map<string, MissingForRunner>> {
  const out = new Map<string, MissingForRunner>();
  if (!athletes.length) return out;
  const ids = athletes.map((a) => a.id);
  // None of these depends on another: together (the feed's watch card waited for them one after the other).
  const [{ split, failed, clubSent }, { data, error: rowsError }, youth, restDays, marked, easy] = await Promise.all([
    weekPlans(db, weekStart, ids, opts.orThrow),
    db.from('workout_deliveries')
      .select('athlete_id, plan_id, workout_date, workout_key, status, error_message, workout_data, created_at')
      .in('athlete_id', ids)
      .gte('workout_date', weekStart)
      .lte('workout_date', addDaysToDateStr(weekStart, 6)),
    // null = not read: no week is known to be anybody's then (own-plan.ts).
    youthReaders(),
    ownRestDays(db, ids, weekStart, { orThrow: opts.orThrow }),
    // Not read throws, always: a reconnect would send what is "missing".
    monitorOnlyOf(db, ids),
    // The same: who is on an easy week.
    onEasyWeek(db, ids, addDaysToDateStr(weekStart, 6)),
  ]);
  // A library workout sent to the pack is beside the day's own: neither delivered nor failed for it.
  const rows = ((data || []) as Row[]).filter(notPackSend);
  // Without the list a youth would be reminded of the club's workout.
  if (!youth && opts.orThrow) throw new YouthNotRead();
  // What was delivered is not known, so nothing is known to be missing.
  if (rowsError && opts.orThrow) throw new Error('the deliveries of the runners could not be read');
  if (rowsError) {
    const none = { ...missingFrom({ today, weekStart, planDays: [], clubSent: false, dayDates: [], dayInFlight: [], delivered: [], garminConnected: true, lastError: null }), ownDates: [] };
    for (const id of ids) out.set(id, none);
    return out;
  }
  const accountTold = rows.some(onEarlierAccount) && (await changeOn(db));
  const isPublished = await publishedSessions(db, [...new Set(rows.filter(isDayRow).map((r) => r.workout_date))], opts.orThrow);
  // The days of the runner's own pack, from the copy their watch gets; the packs are read only when their days differ.
  const weekDays = new Map<string, ReturnType<typeof packDays>>();
  let keyOf: Awaited<ReturnType<typeof packKeyReader>> | null = null;
  const daysOf = async (plan: PlanRow, groupId: string | null | undefined) => {
    const days = weekDays.get(plan.id) ?? packDays(plan);
    weekDays.set(plan.id, days);
    if (days.same) return days.of('group1');
    keyOf ??= await packKeyReader(db);
    return days.of(keyOf(groupId));
  };
  // Asked once, for the first runner it matters to.
  let noPackNoWeek: boolean | null = null;
  for (const a of athletes) {
    const mine = rows.filter((r) => r.athlete_id === a.id);
    const rests = restDays.get(a.id);
    // Not read: nothing is known to be missing, and the club's week does not stand in for it.
    const { plan, kind, ownOnly } = chooseOwnPlan(a, youth ? youth.has(a.id) : null, split, failed);
    if (marked.has(a.id) && markStops(kind === 'academy' || kind === 'manual' ? 'personal' : 'club')) {
      out.set(a.id, { expected: [], missing: [], reason: null, fixable: false, ownDates: [], monitorOnly: true });
      continue;
    }
    // On an easy week the club's workouts are not to go to their watch: in a week with none of their own nothing is expected.
    if (easy.has(a.id) && kind !== 'academy' && kind !== 'manual') {
      out.set(a.id, { expected: [], missing: [], reason: null, fixable: false, ownDates: [] });
      continue;
    }
    // A club week that was not sent expects nothing, whatever its days; nor does one that can't go to them before they choose a pack.
    noPackNoWeek ??= clubSent && !a.group_id && kind === 'club' ? await needsPack(db, a, kind) : null;
    const waitsForPack = noPackNoWeek === true && !a.group_id && kind === 'club';
    const planDays = plan && (plan.athlete_id || clubSent) && !waitsForPack ? await daysOf(plan, a.group_id) : [];
    // A race written for them (lib/plans/personal-week.ts) has its day beside their academy week, and
    // is all of the club-shaped week it is stored in for someone with no club week.
    const byHand = weeksByHandOf(split, a.id);
    const races = new Map(kind === 'academy' || (kind === 'manual' && ownOnly) ? byHand.flatMap((p) => personalDates(p, weekStart).map((d) => [d, p.id] as const)) : []);
    const raceDows = [...races.keys()].map((d) => (Date.parse(d) - Date.parse(weekStart)) / 86400000);
    const whole = opts.reconnected === true || !a.garmin_auth;
    const ownWeek = plan && kind && kind !== 'club' ? ownDays(plan, planDays, kind, mine, { clubSent, whole }) : null;
    const own = ownWeek && races.size ? [...new Set([...(kind === 'manual' ? [] : ownWeek), ...raceDows])] : ownWeek;
    const day = ownOnly ? [] : mine.filter((r) => isDayRow(r) && isPublished(r.workout_date));
    const failures = mine.filter((r) => r.status === 'failed' && (r.plan_id === (plan?.id ?? null) || !r.plan_id)).sort((x, y) => x.created_at.localeCompare(y.created_at));
    // On an academy day the club's workout is not the runner's: only their own counts as delivered.
    const theirs = (r: Row) => races.has(r.workout_date) ? r.plan_id === races.get(r.workout_date) : kind !== 'academy' || !r.plan_id || r.plan_id === plan?.id;
    const ownDates = new Set((own ?? []).map((d) => addDaysToDateStr(weekStart, d)));
    const sessionDates = new Set(day.map((r) => r.workout_date).filter((d) => !ownDates.has(d)));
    const stands = (r: Row) => theirs(r) && (!sessionDates.has(r.workout_date) || !r.plan_id || (own !== null && r.plan_id === plan?.id));
    const got = mine.filter((r) => r.status === 'success');
    // In a week written for them the plan itself can hold the session on its new day: then that is its day. Otherwise its day
    // is where the plan has it, also when it stands on another training day: their own send leaves it there (own-week.ts).
    const dayInPlan = new Map(split.given.filter((p) => p.athlete_id === a.id).flatMap((p) =>
      normalizeWorkoutParts({ workouts: extractWorkouts(p.parsed_workouts as Parameters<typeof extractWorkouts>[0]) }).workouts
        .map((x) => [`${p.id}|${x.workoutKey}`, addDaysToDateStr(weekStart, x.dayOfWeek)] as const)));
    const planned = new Set(planDays.map((d) => addDaysToDateStr(weekStart, d)));
    // Another session of that day that was tried and is not there keeps the day open: the one that moved is not all of it.
    // Not an old row of the moved session itself, nor the line a failed send leaves for the whole week (it has no key).
    const arrived = new Set(got.map((r) => `${r.plan_id}|${r.workout_key}`));
    const leftBehind = (r: Row, at: string) => mine.some((o) => o.workout_date === at && o.plan_id === r.plan_id && o.status !== 'success'
      && !!o.workout_key && o.workout_key !== r.workout_key && !arrived.has(`${o.plan_id}|${o.workout_key}`));
    const leftDay = (r: Row) => {
      const given = dayInPlan.get(`${r.plan_id}|${r.workout_key}`);
      return given ? (given === r.workout_date ? null : given) : plan?.athlete_id && planned.has(r.workout_date) ? null : movedFrom(r);
    };
    const homeDate = (r: Row) => { const at = leftDay(r); return at && !leftBehind(r, at) ? at : null; };
    const due = own ?? planDays;
    // Moved for them, and not on the account they have now: due on that day, and no more on the one it left.
    const away = accountTold && plan && due.length
      ? [...onEarlierOnly(mine.filter((r) => r.plan_id === plan.id), planKeys(plan), (r) => r.status === 'success').values()].filter(leftDay)
      : [];
    const awayFrom = away.map(homeDate).filter((at, i): at is string => !!at && stands({ ...away[i], workout_date: at }));
    // Not on the day of a race or of a one-day session: that one is the day's workout, and answers for itself.
    const part = plan ? partDelivered(plan, due, mine, [...got, ...away], leftDay, weekStart, whole) : new Set<string>();
    const partOf = (d: string) => part.has(d) && !races.has(d) && !sessionDates.has(d);
    out.set(a.id, {
      ...missingFrom({
        today, weekStart,
        planDays: [...new Set([...due, ...away.map((r) => dowOf(r.workout_date))])].filter((d) => races.has(addDaysToDateStr(weekStart, d)) || !rests?.has(addDaysToDateStr(weekStart, d))),
        clubSent: own ? true : clubSent,
        dayDates: [...new Set(day.map((r) => r.workout_date))].filter((d) => !rests?.has(d)),
        dayInFlight: day.filter((r) => r.workout_data?.queued === true && r.status === 'pending').map((r) => r.workout_date),
        delivered: got.flatMap((r) => { const at = homeDate(r); return [...(stands(r) ? [r.workout_date] : []), ...(at && stands({ ...r, workout_date: at }) ? [at] : [])]; }).concat(awayFrom).filter((d) => !partOf(d)),
        garminConnected: !!a.garmin_auth,
        tried: failures.length > 0 || mine.some((r) => r.status === 'pending' && r.workout_data?.queued !== true && (r.plan_id === (plan?.id ?? null) || !r.plan_id)),
        lastError: failures.at(-1)?.error_message ?? null,
      }),
      ownDates: [...ownDates],
    });
  }
  return out;
}
