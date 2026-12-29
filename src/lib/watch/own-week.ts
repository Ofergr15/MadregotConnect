import { splitGivenPlans } from '@/lib/plans/given-plan';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { getDisplayWeekStart, planDayKey } from '@/lib/plans/workout-parsing';
import { personalDates } from '@/lib/plans/personal-week';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { clubDaysByPack, packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { packKeyReader } from '@/lib/plans/pack-key';
import { pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { isManualPlan, youthPlanReader } from '@/lib/plans/scope-server';
import type { ParsedWorkout } from '@/lib/ai/types';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import { loadPair } from '@/lib/academy/pairing-server';
import { hasOwnPaces } from '@/lib/academy/own-paces';
import { chooseOwnPlan, weeksByHandOf } from './own-plan';
import { sendOwn } from './own-send';
import { firstOpenDay } from './local-day';
import { needsPack } from './needs-pack';
import { CHOOSE_PACK } from './send-words';
import { leftBehind, type LeftBehind } from './old-stays';
import { SEND_RUNNING } from './send-lock';
import { appleCandidates, deliverWeek, resolveWatchProvider, type WatchProvider } from './index';

// One runner's own week onto their own watch — what POST /api/my-watch does when they
// tap "send to watch", and what a reconnect does by itself (lib/watch/reconnect.ts). Lifted
// out of the route unchanged so both follow one set of rules.

type Db = ReturnType<typeof createServerClient>;

type PlanRow = { id: string; parsed_workouts: unknown; status: string; athlete_id: string | null };

/** The runner's row, their group's paces, and the week that is theirs (lib/watch/own-plan.ts). */
export async function loadOwnWeek(athleteId: string, weekStartDate = getDisplayWeekStart(new Date())) {
  const supabase = createServerClient();
  // The row and the plans don't depend on each other: asked together, one round trip.
  const [{ data: athlete, error: athleteError }, { data: clubRow, error: clubError }, { data: ownRows, error: ownError }, youth] = await Promise.all([supabase
    .from('athletes')
    .select('id, name, garmin_auth, is_academy, group_id, groups!group_id(pace_profile)')
    .eq('id', athleteId)
    .maybeSingle(),
  supabase
    .from('weekly_plans')
    .select('id, parsed_workouts, status, athlete_id')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStartDate)
    // The club's week only. A trainee's own academy week is a weekly_plans row too
    // (athlete_id set) and would otherwise compete for limit(1).
    .is('athlete_id', null)
    // A week can hold a draft and a pushed plan; 'pushed' sorts after 'draft' and 'partial'.
    .order('status', { ascending: false })
    .limit(1)
    .maybeSingle(),
  // Written for this runner: their academy week, and a week written by hand
  // (add_personal_workout), which already carries the club's other days.
  supabase
    .from('weekly_plans')
    .select('id, parsed_workouts, status, athlete_id')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStartDate)
    .eq('athlete_id', athleteId)
    .order('created_at', { ascending: false }),
  // null = not read (own-plan.ts).
  youthPlanReader(athleteId)]);
  // What reaches a runner's own watch was given to them: a draft is "no plan" (lib/plans/given-plan.ts).
  const split = await splitGivenPlans(supabase, [...((ownRows || []) as PlanRow[]), ...(clubRow ? [clubRow as PlanRow] : [])]);
  const runner = { is_academy: null, ...(athlete as { is_academy?: boolean | null; group_id?: string | null } | null), id: athleteId };
  // The runner not read = nothing is known about whose week it is.
  return { supabase, weekStartDate, athlete, split, youth, ...chooseOwnPlan(runner, youth, split, { own: !!ownError || !!athleteError, club: !!clubError }) };
}

/** Garmin when the row says so — decided without a query. Otherwise the Apple lookup; one that fails throws, or an iPhone runner reads "Garmin is not connected". */
export async function providerFor(
  supabase: Db,
  athlete: { id: string; name?: string | null; garmin_auth?: unknown } | null,
): Promise<WatchProvider> {
  if (!athlete) return 'garmin';
  const target = { id: athlete.id, name: athlete.name || '', garmin_auth: athlete.garmin_auth };
  return resolveWatchProvider(target, await appleCandidates(supabase, [target], { orThrow: true }));
}

export type OwnWeekResult =
  /** `left`: earlier workouts that stayed on the watch, of the week and the races sent with it. */
  /** `moved`: planned dates nothing was sent to, because their sessions stand on the day a coach moved them to. */
  | { status: 'ok'; provider: WatchProvider; weekStartDate: string; left?: LeftBehind; moved?: string[] }
  | { status: 'garmin-not-connected' | 'no-plan' | 'no-workouts' | typeof SEND_RUNNING }
  | { status: 'failed'; error: string };

/**
 * Pace-zone alarms on a trainee's academy week that goes by itself, or one day of it (resend-day.ts): the careful rule of the coach's
 * "send again" (api/academy/dispatch/resend). Their watch is to beep at all (lib/academy/pace-alerts.ts) and the trainee has a band, an
 * offset or a test to price paces from (own-paces.ts); without any the paces are somebody else's, and an alarm on those
 * is worse than none. Unreadable = no alarm.
 */
export async function academyAlarms(athleteId: string): Promise<boolean> {
  try {
    const found = await loadPair(athleteId);
    const db = createServerClient();
    return found.ok && await paceAlertsFor({ id: athleteId, is_academy: found.pair.isAcademy }, db) && await hasOwnPaces(db, found.pair);
  } catch {
    return false;
  }
}

/** The dates of a week made by hand that alone are this runner's, or null when all of it goes. */
function raceDays(plan: PlanRow, week: string, o: { trainee: boolean; ownOnly: boolean; asked?: string }): string[] | null {
  if (!o.trainee || !isManualPlan(plan)) return null;
  if (o.asked) return [o.asked];
  const dates = personalDates(plan, week);
  return o.ownOnly && dates.length ? dates : null; // no club week for them
}

/**
 * `planId`: this plan of theirs and no other (staff have just written it for them, for `date`). It is
 * stored inside the club's week: a trainee of the academy gets that day alone.
 * `today`: the runner's own date when their phone said its zone (./local-day).
 * `byRunner`: with `planId`, still the runner's own send and not staff's.
 * `without`: dates left as they are, because something else is due on them (lib/watch/reconnect.ts).
 */
export async function pushOwnWeek(athleteId: string, weekStartDate?: string, opts: { planId?: string; date?: string; byRunner?: true; without?: ReadonlySet<string>; today?: string } = {}): Promise<OwnWeekResult> {
  const own = await loadOwnWeek(athleteId, weekStartDate);
  const { supabase, weekStartDate: week, athlete } = own;
  const named = opts.planId ? own.split.given.find((p) => p.id === opts.planId && p.athlete_id === athleteId) ?? weeksByHandOf(own.split, athleteId).find((p) => p.id === opts.planId) : null;
  // A named plan that is not there is never replaced by another one.
  const plan = opts.planId ? named : own.plan;
  if (!athlete && own.notRead) return { status: 'failed', error: 'plan-not-read' };
  const provider = await providerFor(supabase, athlete).catch(() => null);
  if (!provider) return { status: 'failed', error: 'plan-not-read' };
  if (!athlete?.garmin_auth && provider !== 'apple') return { status: 'garmin-not-connected' };
  if (!plan && own.notRead) return { status: 'failed', error: 'plan-not-read' };
  // A named race sits inside the club's week: for a youth that day alone goes, so who is one has to be known.
  if (named && own.youth === null && !athlete?.is_academy) return { status: 'failed', error: 'plan-not-read' };
  if (!plan?.parsed_workouts) return { status: 'no-plan' };
  if (!opts.planId && await needsPack(supabase, athlete as { group_id?: string | null }, own.kind)) return { status: 'failed', error: CHOOSE_PACK };

  // Every pack's pace on the watch, not only this runner's, from either stored shape
  // (lib/plans/pack-copies). A week written for this runner (academy, by hand) is theirs as written, but for the club's days
  // in one made by hand: those are their pack's. A race that goes alone needs no pack.
  const race = raceDays(plan, week, { trainee: own.ownOnly || !!athlete?.is_academy, ownOnly: own.ownOnly, asked: opts.date });
  const written = plan.parsed_workouts as { workouts?: ParsedWorkout[] };
  const copies = plan.athlete_id && Array.isArray(written.workouts) ? (race ? null : clubDaysByPack(written)) : packCopies(plan.parsed_workouts);
  // Which of the plan's three copies is this runner's (lib/plans/pack-key). Not read = nothing goes: another pack's paces otherwise.
  const packKey = copies ? await packKeyReader(supabase).catch(() => null) : null;
  if (copies && !packKey) return { status: 'failed', error: 'plan-not-read' };
  const plannedWorkouts = copies && packKey ? packWeekForWatch(copies, packKey((athlete as { group_id?: string | null }).group_id)) : normalizeWorkoutParts({ workouts: written.workouts ?? [] }).workouts;
  let planned = plannedWorkouts.filter((w) => {
    const d = planDayKey(week, w.dayOfWeek);
    return (!race || race.includes(d)) && !opts.without?.has(d);
  });
  if (planned.length === 0) return { status: 'no-workouts' };

  // A race written for them waits beside their academy week, which leaves its day alone once it is
  // on the watch, or in the iPhone's queue (push-week.ts, providers/apple.ts): so it goes first.
  let raced = false;
  let raceError: string | null = null;
  const raceMissing = new Set<string>();
  const lefts: Array<LeftBehind | undefined> = [];
  if (!opts.planId && own.kind === 'academy') {
    for (const r of weeksByHandOf(own.split, athleteId).filter((p) => personalDates(p, week).some((d) => d >= firstOpenDay(opts.today)))) {
      for (const date of personalDates(r, week)) {
        const out = await pushOwnWeek(athleteId, week, { planId: r.id, byRunner: true, date, today: opts.today });
        if (out.status === SEND_RUNNING) return out;
        // The other days go all the same, and the answer below still says the race did not. Its own day is left as it is:
        // the coach's ordinary workout is not for a race day.
        if (out.status === 'failed') { raceError = out.error; raceMissing.add(date); }
        if (out.status === 'ok') { raced = true; lefts.push(out.left); }
      }
    }
  }

  if (raceError) {
    planned = planned.filter((w) => !raceMissing.has(planDayKey(week, w.dayOfWeek)));
    if (!planned.length) return { status: 'failed', error: raceError };
  }

  // Never on the club's week or one written by hand, even for an academy athlete.
  const paceTarget = plan.athlete_id && !isManualPlan(plan) ? await academyAlarms(athleteId) : false;
  // A self-push or a reconnect: the runner is holding the phone that just did this.
  const input = { supabase, athlete: athlete as never, plannedWorkouts: planned, weekStartDate: week, planId: plan.id, paceTarget, today: opts.today, notify: false, from: 'own-week' as const };
  let result: PushResult | null;
  let moved: string[] = [];
  let anyMoved = false;
  if (opts.planId && !opts.byRunner) {
    // Staff have just written it for this day: it goes there.
    result = provider === 'apple' ? await deliverWeek('apple', input) : await pushWeekToAthlete({ ...input, cleanDayOnce: true });
  } else {
    const out = await sendOwn(provider, { ...input, without: new Set([...(opts.without ?? []), ...raceMissing]) });
    if (out.status === 'busy') return { status: SEND_RUNNING };
    if (out.status === 'not-read') return { status: 'failed', error: 'plan-not-read' };
    ({ result, moved } = out);
    anyMoved = out.sent < planned.length;
  }
  if (result?.busy) return { status: SEND_RUNNING };
  if (result?.status === 'failed') return { status: 'failed', error: result.error || 'push-failed' };
  if (raceError) return { status: 'failed', error: raceError };
  // Only days that have passed beside what a coach moved: that one is on the watch, so it is not "nothing to send".
  if (result?.nothingSent && !raced && !anyMoved) return { status: 'no-workouts' };
  const stayed = [...lefts, result ? leftBehind(result) : undefined].filter((l): l is LeftBehind => !!l);
  if (!stayed.length) return { status: 'ok', provider, weekStartDate: week, ...(moved.length ? { moved } : {}) };
  // Anything new in the whole send counts as arrived, also when only another part of it left something behind.
  const left = { days: [...new Set(stayed.flatMap((l) => l.days))].sort(), arrived: raced || !!result?.workoutIds?.length };
  return { status: 'ok', provider, weekStartDate: week, left, ...(moved.length ? { moved } : {}) };
}
