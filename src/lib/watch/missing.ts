import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { extractWorkouts, hasSteps } from '@/lib/plans/workout-parsing';
import { shouldTellAthlete } from '@/lib/garmin/delivery-failure';
import { addDaysToDateStr } from '@/lib/utils';
import { splitGivenPlans } from '@/lib/plans/given-plan';
import { isManualPlan, youthReaders } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { chooseOwnPlan } from './own-plan';
import { ownRestDays } from './own-rest-days';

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
// MISSING = expected − dates with a confirmed delivery for this runner.

type Db = ReturnType<typeof createServerClient>;

export type MissingReason = 'disconnected' | 'failed';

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
  const reason: MissingReason = i.garminConnected ? 'failed' : 'disconnected';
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
  if (orThrow && (ownError || clubError || split.allFailed || split.unread.some((p) => !p.athlete_id))) throw new Error('the weeks of the runners could not be read');
  // Whether the club's week went out to the watches.
  const clubId = split.given.find((p) => !p.athlete_id)?.id;
  if (!clubId) return { split, failed, clubSent: false };
  const { data: one, error: oneError } = await db.from('workout_deliveries').select('id').eq('plan_id', clubId).eq('status', 'success').limit(1);
  if (orThrow && oneError) throw new Error('whether the week was sent could not be read');
  return { split, failed, clubSent: (one || []).length > 0 };
}

const daysOf = (plan: PlanRow) => [...new Set(extractWorkouts(plan.parsed_workouts).filter(hasSteps).map((w) => w.dayOfWeek))];

/** The days of a runner's own week a watch should hold: see the head of the file. */
function ownDays(plan: PlanRow, kind: 'academy' | 'manual', rows: Row[], o: { clubSent: boolean; whole: boolean }): number[] {
  const failed = rows.some((r) => r.plan_id === plan.id && r.status === 'failed');
  // A week written by hand carries the club's days too, and stays 'draft' (lib/plans/given-plan.ts).
  if (o.whole || failed || (kind === 'manual' ? o.clubSent : plan.status === 'pushed')) return daysOf(plan);
  return [];
}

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
  /** The dates of a week written for this runner: their session is that week's, not a one-day one. */
  ownDates: string[];
}

/**
 * The answer for many runners at once — one read of the week's plans and one of the deliveries.
 * `reconnected`: the watch was just connected, so everything given to the runner is due on it.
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
  const [{ split, failed, clubSent }, { data, error: rowsError }, youth, restDays] = await Promise.all([
    weekPlans(db, weekStart, ids, opts.orThrow),
    db.from('workout_deliveries')
      .select('athlete_id, plan_id, workout_date, workout_key, status, error_message, workout_data, created_at')
      .in('athlete_id', ids)
      .gte('workout_date', weekStart)
      .lte('workout_date', addDaysToDateStr(weekStart, 6)),
    // null = not read: no week is known to be anybody's then (own-plan.ts).
    youthReaders({ orThrow: true }).catch((err) => { if (opts.orThrow) throw err; return null; }),
    ownRestDays(db, ids, weekStart, { orThrow: opts.orThrow }),
  ]);
  const rows = (data || []) as Row[];
  // What was delivered is not known, so nothing is known to be missing.
  if (rowsError && opts.orThrow) throw new Error('the deliveries of the runners could not be read');
  if (rowsError) {
    const none = { ...missingFrom({ today, weekStart, planDays: [], clubSent: false, dayDates: [], dayInFlight: [], delivered: [], garminConnected: true, lastError: null }), ownDates: [] };
    for (const id of ids) out.set(id, none);
    return out;
  }
  const isPublished = await publishedSessions(db, [...new Set(rows.filter(isDayRow).map((r) => r.workout_date))], opts.orThrow);
  for (const a of athletes) {
    const mine = rows.filter((r) => r.athlete_id === a.id);
    const rests = restDays.get(a.id);
    // Not read: nothing is known to be missing, and the club's week does not stand in for it.
    const { plan, kind, ownOnly } = chooseOwnPlan(a, youth && youth.has(a.id), split, failed);
    // A race written for them (lib/plans/personal-week.ts) has its day beside their academy week, and
    // is all of the club-shaped week it is stored in for someone with no club week.
    const byHand = split.given.filter((p) => p.athlete_id === a.id && isManualPlan(p));
    const races = new Map(kind === 'academy' || (kind === 'manual' && ownOnly) ? byHand.flatMap((p) => personalDates(p, weekStart).map((d) => [d, p.id] as const)) : []);
    const raceDows = [...races.keys()].map((d) => (Date.parse(d) - Date.parse(weekStart)) / 86400000);
    const ownWeek = plan && kind && kind !== 'club' ? ownDays(plan, kind, mine, { clubSent, whole: opts.reconnected === true || !a.garmin_auth }) : null;
    const own = ownWeek && races.size ? [...new Set([...(kind === 'manual' ? [] : ownWeek), ...raceDows])] : ownWeek;
    const day = ownOnly ? [] : mine.filter((r) => isDayRow(r) && isPublished(r.workout_date));
    const failures = mine.filter((r) => r.status === 'failed' && (r.plan_id === (plan?.id ?? null) || !r.plan_id)).sort((x, y) => x.created_at.localeCompare(y.created_at));
    // On an academy day the club's workout is not the runner's: only their own counts as delivered.
    const theirs = (r: Row) => races.has(r.workout_date) ? r.plan_id === races.get(r.workout_date) : kind !== 'academy' || !r.plan_id || r.plan_id === plan?.id;
    const ownDates = new Set((own ?? []).map((d) => addDaysToDateStr(weekStart, d)));
    const sessionDates = new Set(day.map((r) => r.workout_date).filter((d) => !ownDates.has(d)));
    const stands = (r: Row) => theirs(r) && (!sessionDates.has(r.workout_date) || !r.plan_id || (own !== null && r.plan_id === plan?.id));
    out.set(a.id, {
      ...missingFrom({
        today, weekStart,
        planDays: (own ?? (plan ? daysOf(plan) : [])).filter((d) => races.has(addDaysToDateStr(weekStart, d)) || !rests?.has(addDaysToDateStr(weekStart, d))),
        clubSent: own ? true : clubSent,
        dayDates: [...new Set(day.map((r) => r.workout_date))].filter((d) => !rests?.has(d)),
        dayInFlight: day.filter((r) => r.workout_data?.queued === true && r.status === 'pending').map((r) => r.workout_date),
        delivered: mine.filter((r) => r.status === 'success' && stands(r)).map((r) => r.workout_date),
        garminConnected: !!a.garmin_auth,
        lastError: failures.at(-1)?.error_message ?? null,
      }),
      ownDates: [...ownDates],
    });
  }
  return out;
}
