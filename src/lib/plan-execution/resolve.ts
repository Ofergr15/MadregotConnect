import { readWorkout } from '@/lib/run-analysis/workout';
import { satelliteIds } from './satellite';
import { droppedCopiesOf } from './run-match';
import { lapsTogether, loadPieces, piecesSince, together, togetherFacts, type Pieces } from './pieces';
/**
 * Plan vs. Execution — turning rows into verdicts.
 *
 * The DB half of the feature: find the workout a run was run FOR, then hand it
 * and the run to the existing adherence/segment engines and `buildVerdict`.
 *
 * Two entry points on purpose, because the two callers have opposite budgets:
 *
 *  - `resolveExecutionSummaries` — a feed page's worth of runs, three queries
 *    total, read-only, and it will NOT go looking for a match that isn't stored
 *    yet. A ring is worth three queries; it is not worth re-running the matcher
 *    for twenty athletes on every scroll.
 *  - `resolveExecutionVerdict` — one run, opened deliberately. This one goes
 *    through `ensureMatchedWorkout`, which computes and persists a match when
 *    none exists, so a run synced before the matcher last ran still gets graded.
 *
 * Laps follow the same split. The batch path reads only what's already stored
 * (the Strava sync writes them, and any earlier open of the run cached them). The
 * single-run path will fetch them from Garmin once and write them back — see
 * `ensureLaps`, and why a paced session with no laps is otherwise graded on
 * distance alone.
 *
 * ── One scorer, two ways of finding the plan ────────────────────────────────
 * Everything here resolves the plan through `activity_plan_matches` — the stored
 * matcher result. The club feed (`lib/feed/plan-verdicts.ts`) and the activity
 * detail (`api/academy/segments`) instead resolve it by DATE: the plan for that
 * calendar week, the workout for that day of the week.
 *
 * Both hand the result to the same `buildVerdict`, so neither is a second scoring
 * implementation and a given (run, workout) pair grades identically either way.
 * They can still pick DIFFERENT workouts for one run, in exactly one case: the
 * athlete ran a session on a day other than the one it was planned for. The
 * matcher is built to follow that; date arithmetic isn't, and reports the day's
 * own workout as missed.
 *
 * Left standing rather than unified because the divergence is narrow and the fix
 * is a real piece of work — the segments route would have to take the matcher, and
 * it is also the thing that draws the pace bands, which are per-plan-day. Worth
 * doing; not worth doing inside a merge.
 */

import type { createServerClient } from '@/lib/supabase/server';
import { persistRefreshedGarminTokens } from '@/lib/garmin/persist-tokens';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { ActualActivity, AdherenceTolerances } from '@/lib/academy/adherence';
import { assessWorkout, buildPlannedWorkout } from '@/lib/academy/adherence';
import {
  findPlannedEfforts,
  flattenPlannedSteps,
  matchLapsToSteps,
  type EffortReport,
  type Lap,
  type SegmentReport,
} from '@/lib/academy/segments';
import { GarminClient } from '@/lib/garmin/client';
import { ensureMatchedWorkout } from '@/lib/plans/matched-workout';
import { isClubMatch, matchIsTheirs } from '@/lib/plans/club-week';
import { isMissingMatchesTable, workoutPlanForGroup } from '@/lib/plans/match-athlete-activities';
import { activityLocalDateStr } from '@/lib/utils';
import { errorCode } from '@/lib/errors/swallowed';
import { hasStoredLaps, normalizeStoredLaps, type StoredLap } from '@/lib/garmin/laps';
import {
  buildVerdict,
  toExecutionSummary,
  type ExecutionSummary,
  unreadSummary,
  type ExecutionVerdict,
} from './verdict';
import { OLD_SCORE, scoredPace, scoreRules, scoreRun, type RulesOn } from './score-rules';
import { oneTruthOf } from './one-truth';
import { pickPlanned } from './ran-lane';
import { laneWorkouts, type Lane } from '@/lib/academy/group-lane';
import { tolerancesOf, type TolerancesArg } from '@/lib/pace-band/server';

type SupabaseServer = ReturnType<typeof createServerClient>;

/** Columns a verdict needs off the activity row. */
export const ACTIVITY_SELECT = `
  id, athlete_id, garmin_activity_id, start_time, distance, duration, moving_duration,
  average_pace, activity_type, laps, executed_workout
`;

export interface ActivityRow {
  id: string;
  athlete_id: string;
  garmin_activity_id: number | null;
  start_time: string;
  distance: number | null;
  duration: number | null;
  moving_duration: number | null;
  average_pace: number | null;
  activity_type: string | null;
  laps: unknown;
  executed_workout?: unknown;
}

function toActual(row: ActivityRow): ActualActivity {
  return {
    id: row.id,
    date: activityLocalDateStr(row.start_time),
    distance: row.distance ?? 0,
    duration: row.duration ?? 0,
    movingDuration: row.moving_duration,
    averagePace: row.average_pace,
    activityType: row.activity_type ?? undefined,
  };
}

/**
 * The per-rep report for one run, or null when there are no laps to read.
 *
 * Exported for the academy roll-up, which reaches a verdict from the other
 * direction: it already holds the week's adherence rows from `assessWeek` and only
 * needs the reps. Sharing this is what keeps the coach's percentage identical to
 * the one the athlete sees on the run — two implementations of "which reps
 * counted" would eventually disagree, and the coach would be the last to know.
 */
export function segmentReportFor(workout: ParsedWorkout, laps: Lap[], paceSec: number, workOnly = false, lapFor?: number[]): SegmentReport | null {
  if (laps.length === 0) return null;
  return matchLapsToSteps(flattenPlannedSteps(workout), laps, { paceSec, workOnly, ...(lapFor ? { lapFor } : {}) });
}

/**
 * The order-free rep count for one run, or null when there are no laps to read.
 *
 * The companion to `segmentReportFor`, and it has to travel with it everywhere:
 * the positional match needs one lap per planned step, which most real runs don't
 * have, and until this reached `buildVerdict` a session that was a set short
 * scored on its whole-run distance and one block's pace alone — 97% on a run the
 * coach's own compliance table already called "partially done, 15 of 19 reps at
 * target". Same laps, same tolerance, so the two surfaces cannot disagree.
 */
export function effortReportFor(workout: ParsedWorkout, laps: Lap[], paceSec: number, workOnly = false): EffortReport | null {
  if (laps.length === 0) return null;
  return findPlannedEfforts(flattenPlannedSteps(workout), laps, paceSec, workOnly);
}

/** Did the coach actually prescribe paces here? Only then are laps worth a call. */
function prescribesPace(workout: ParsedWorkout): boolean {
  return flattenPlannedSteps(workout).some((segment) => !!segment.paceMin);
}

/**
 * The laps for one run, fetching them from Garmin the first time if need be.
 *
 * Without this the rep-by-rep breakdown only ever appeared on runs that some
 * OTHER screen had already enriched, and a paced session with no cached laps got
 * graded on distance alone — which is ~100% for anyone who finished the session,
 * however wrong their paces were. `api/academy/segments` has fetched laps
 * on demand for exactly this reason since it shipped; this mirrors it, including
 * the write-back, so the cost is paid once per run and every later reader (the
 * feed rings, the push) gets the reps for free.
 *
 * Deliberately narrow: only for a plan that prescribes paces, only when nobody
 * has looked yet, and any failure just means no reps. It never blocks a verdict.
 */
async function ensureLaps(
  supabase: SupabaseServer,
  row: ActivityRow,
  workout: ParsedWorkout,
  readOnly = false,
  /** A run under `score_one_truth`: whose watch it is, not read, throws. Without the laps it would be graded by its distance. */
  orThrow = false,
): Promise<Lap[]> {
  if (hasStoredLaps(row.laps)) return normalizeStoredLaps(row.laps);
  if (!row.garmin_activity_id || !prescribesPace(workout)) return [];

  let unread: unknown = null;
  try {
    const { data: athlete, error } = await supabase
      .from('athletes')
      .select('garmin_auth')
      .eq('id', row.athlete_id)
      .maybeSingle();
    if (error && orThrow) { unread = error; throw error; }
    if (!athlete?.garmin_auth) return [];

    const client = new GarminClient(athlete.garmin_auth as never);
    const raw = await client.getActivitySplits(Number(row.garmin_activity_id));
    await persistRefreshedGarminTokens(supabase, row.athlete_id, client);
    // One lap is the whole run relabelled — no more use than no laps at all.
    const laps = Array.isArray(raw) && raw.length > 1 ? normalizeStoredLaps(raw) : [];

    // Write back either way. `[]` is the "already asked" marker that stops every
    // future open of this run from paying for the same empty answer. Not when
    // read-only (an admin viewing the app as this athlete).
    if (!readOnly) await supabase
      .from('athlete_activities')
      .update({ laps })
      .eq('id', row.id)
      .then(() => {}, () => {});

    return laps;
  } catch {
    if (unread) throw unread;
    return [];
  }
}

/**
 * The one place a (run, planned workout) pair becomes a verdict.
 *
 * Laps are passed in rather than read off the row: the batch path uses only what
 * is already stored, while the single-run path may have just fetched them.
 */
/** A run's laps as the steps it ran (readWorkout) — shared with api/academy/segments. */
export function stepLaps(row: { laps: unknown; executed_workout?: unknown }, laps: Lap[]): Lap[] {
  if (!row.executed_workout || !Array.isArray(row.laps)) return laps;
  try {
    const w = readWorkout(row.laps as never, row.executed_workout as never, 0);
    if (!w) return laps;
    return w.segments.filter((x) => x.seconds > 0).map((x) => ({ distance: x.meters, duration: x.seconds, averagePace: x.pace, averageHR: x.hr }));
  } catch { return laps; }
}

function verdictFor(
  row: ActivityRow,
  workout: ParsedWorkout | null,
  tolerances: AdherenceTolerances,
  stored: Lap[],
  /** The workout was recorded in pieces and `row` is its main part: graded with the figures of all of them. */
  pieces: Pieces | null = null,
  rulesOn: RulesOn = () => OLD_SCORE,
  /** The pack `workout` is of, and its week: read only for a run the new rules cover. */
  graded: { lane: number; plan: unknown } = { lane: 1, plan: null },
): ExecutionVerdict {
  let laps = stored;
  if (!workout) {
    return buildVerdict({
      activityId: row.id,
      athleteId: row.athlete_id,
      adherence: null,
      segments: null,
      tolerances,
    });
  }

  const actual = { ...toActual(row), ...(pieces ? together(pieces) : {}) };
  const planned = buildPlannedWorkout(workout, actual.date);
  const adherence = assessWorkout(planned, actual, tolerances);
  // The watch's laps read by the steps actually run (run-analysis/workout readWorkout):
  // one lap per step, and the main part a stuck open step swallowed handed back to the
  // steps it skipped. Raw 1 km auto-laps scored a 14 + 7 + 7 at 52% (Ofer 10-23) — no
  // lap the size of any block, so most of the session counted as not found.
  const ranLaps = stepLaps(row, laps);
  laps = lapsTogether(ranLaps, pieces);
  const rules = rulesOn(actual.date);
  const segments = segmentReportFor(workout, laps, tolerances.paceSec, rules.workOnly);
  const day = new Date(`${actual.date}T12:00:00Z`).getUTCDay();
  const { pace, scope, ...parts } = scoredPace({
    pace: adherence.pace, planned: workout, laps: stored as StoredLap[], ranLaps, executed: row.executed_workout, lane: graded.lane as Lane,
    plannedFor: (l) => (graded.plan ? pickPlanned(laneWorkouts(graded.plan, l), day, workout.workoutKey) : workout), pieces, paceSec: tolerances.paceSec, rules,
  });

  const verdict = scoreRun({
    activityId: row.id,
    athleteId: row.athlete_id,
    adherence: { ...adherence, pace },
    segments,
    efforts: effortReportFor(workout, laps, tolerances.paceSec, rules.workOnly),
    tolerances,
    workoutName: workout.name,
    ...scope,
  }, { planned: workout, rules, laps, ...parts });
  return { ...verdict, ...togetherFacts(pieces) };
}

/**
 * Verdicts for many runs at once, from stored matches only.
 *
 * Returns a verdict for every id that named a real activity row — `unplanned`
 * for the ones with no match, which is the answer the UI shows rather than
 * silently omitting the run.
 */
export async function resolveExecutionSummaries(
  supabase: SupabaseServer,
  activityIds: string[],
  /** One set for every run, or per run's athlete (lib/pace-band, flag `pace_band_setting`). */
  tolerances: TolerancesArg,
): Promise<ExecutionSummary[]> {
  if (activityIds.length === 0) return [];

  const { data: activityRows, error: activityError } = await supabase
    .from('athlete_activities')
    .select(ACTIVITY_SELECT)
    .in('id', activityIds);
  if (activityError) throw activityError;
  const activities = (activityRows || []) as unknown as ActivityRow[];
  if (activities.length === 0) return [];

  // A run under `score_one_truth` never gets another score for something that was not read: it comes back with none, marked, and is
  // asked again. The other runs of the list are graded as ever.
  const rulesOn = await scoreRules(supabase);
  const covered = (row: ActivityRow) => !!rulesOn(activityLocalDateStr(row.start_time)).oneTruth;
  if (!activities.some(covered)) return summariesOf(supabase, activities, tolerances, rulesOn, { orThrow: false });
  try { return await summariesOf(supabase, activities, tolerances, rulesOn, { orThrow: true }); } catch (err) {
    console.error('Execution summaries failed (no score for these runs):', errorCode(err));
    const others = activities.filter((row) => !covered(row));
    const graded = new Map((others.length ? await summariesOf(supabase, others, tolerances, rulesOn, { orThrow: false }) : []).map((s) => [s.activityId, s]));
    return activities.map((row) => graded.get(row.id) ?? unreadSummary(row.id));
  }
}

/** These runs graded. `sure`: what could not be read throws, instead of being taken for an answer that grades by something else. */
async function summariesOf(supabase: SupabaseServer, activities: ActivityRow[], tolerances: TolerancesArg, rulesOn: RulesOn, sure: { orThrow: boolean }): Promise<ExecutionSummary[]> {
  // activity_plan_matches (migration 054) may not be applied — then nothing is
  // matched and every run comes back `unplanned`, which is honest and renders.
  let matches: Array<StoredPlanMatch & { match_method?: string | null }> = [];
  const matchResult = await supabase
    .from('activity_plan_matches')
    .select('activity_id, weekly_plan_id, workout_key, group_number, match_method')
    .in('activity_id', activities.map((row) => row.id));
  if (matchResult.error) {
    if (!isMissingMatchesTable(matchResult.error)) throw matchResult.error;
  } else {
    matches = matchResult.data || [];
    // A run with no match of its own may have it on its dropped copy (run-match.ts): two reads for all of them.
    const has = new Set(matches.map((match) => match.activity_id));
    const copies = await droppedCopiesOf(supabase, activities.filter((row) => !has.has(row.id)), sure);
    if (copies.size) {
      const { data, error } = await supabase
        .from('activity_plan_matches')
        .select('activity_id, weekly_plan_id, workout_key, group_number, match_method')
        .in('activity_id', [...copies.values()].flat());
      if (error && sure.orThrow) throw error;
      // Not read: graded by what is known, as before the copies were asked.
      const onCopy = new Map((error ? [] : data || []).map((match) => [match.activity_id as string, match]));
      for (const [kept, ids] of copies) {
        const match = ids.map((id) => onCopy.get(id)).find(Boolean);
        if (match) matches.push({ ...match, activity_id: kept });
      }
    }
  }

  const planIds = [...new Set(matches.map((match) => match.weekly_plan_id))];
  const plansById = new Map<string, unknown>();
  if (planIds.length) {
    const { data: planRows, error: planError } = await supabase
      .from('weekly_plans')
      .select('id, parsed_workouts, athlete_id, week_start_date')
      .in('id', planIds);
    if (planError) throw planError;
    for (const plan of planRows || []) plansById.set(plan.id, plan.parsed_workouts);
    const planOf = new Map((planRows || []).map((plan) => [plan.id, plan]));
    const athleteOf = new Map(activities.map((row) => [row.id, row.athlete_id]));
    // Asked only for a match that hangs on it: a week before the rule is not failed by a pack history that was not read.
    const asked = matches.some((match) => isClubMatch(planOf.get(match.weekly_plan_id), match.match_method));
    const theirs = asked ? await matchIsTheirs(supabase, activities.map((row) => row.athlete_id), planRows || []) : () => true;
    matches = matches.filter((match) => theirs(athleteOf.get(match.activity_id) ?? '', planOf.get(match.weekly_plan_id), match.match_method));
  }

  const piecesFor = await loadPieces(supabase, activities, await piecesSince(supabase, sure), sure);
  const own = summariesFromRows(activities, matches, plansById, tolerances, piecesFor, rulesOn);
  const one = await oneTruthOf(supabase, activities, rulesOn, { readOnly: true });
  return one.size ? own.map((s) => { const run = one.get(s.activityId); return run ? toExecutionSummary(run.verdict) : s; }) : own;
}

/** The pieces of the workout this run is graded against, when it was run on its own day. */
function piecesOn(row: ActivityRow, workout: ParsedWorkout | null, plan: ParsedWorkout[], piecesFor: Awaited<ReturnType<typeof loadPieces>>): Pieces | null {
  if (!workout) return null;
  const day = new Date(`${activityLocalDateStr(row.start_time)}T12:00:00Z`).getUTCDay();
  const found = piecesFor(row, plan.filter((w) => w.dayOfWeek === day));
  return found?.workout.workoutKey === workout.workoutKey ? found : null;
}

/** A stored plan match, as `activity_plan_matches` holds it. */
export interface StoredPlanMatch { activity_id: string; weekly_plan_id: string; workout_key: string; group_number: number }

/**
 * The pure half of `resolveExecutionSummaries`: rows in, summaries out, no DB. Shared with the
 * pace-band replay (scripts/replay-pace-band.mts), so the replay grades a run exactly as the
 * batch route does.
 */
export function summariesFromRows(
  activities: ActivityRow[],
  matches: StoredPlanMatch[],
  plansById: Map<string, unknown>,
  tolerances: TolerancesArg,
  piecesFor: Awaited<ReturnType<typeof loadPieces>> = () => null,
  rulesOn: RulesOn = () => OLD_SCORE,
): ExecutionSummary[] {
  const matchByActivity = new Map(matches.map((match) => [match.activity_id, match]));
  // One plan is shared by everyone in a lane, so the flatten-and-normalize pass
  // is cached per (plan, lane) instead of run once per card.
  const workoutsCache = new Map<string, ParsedWorkout[]>();
  const workoutsFor = (planId: string, groupNumber: number): ParsedWorkout[] => {
    const key = `${planId}:${groupNumber}`;
    const cached = workoutsCache.get(key);
    if (cached) return cached;
    const plan = workoutPlanForGroup(plansById.get(planId), groupNumber);
    const workouts = plan?.workouts || [];
    workoutsCache.set(key, workouts);
    return workouts;
  };

  return activities.map((row) => {
    const match = matchByActivity.get(row.id);
    const workouts = match ? workoutsFor(match.weekly_plan_id, match.group_number) : [];
    const workout = workouts.find((candidate) => candidate.workoutKey === match?.workout_key) ?? null;
    return toExecutionSummary(verdictFor(row, workout, tolerancesOf(tolerances, row.athlete_id), normalizeStoredLaps(row.laps), piecesOn(row, workout, workouts, piecesFor),
      rulesOn, { lane: match?.group_number ?? 1, plan: match ? plansById.get(match.weekly_plan_id) : null }));
  });
}

/**
 * The full verdict for one run — metric rows and per-rep pace verdicts included.
 *
 * Unlike the batch path this WILL run the matcher (via `ensureMatchedWorkout`)
 * when nothing is stored, because the athlete is looking at this one run right
 * now and "no plan" is a much worse answer than a slower response.
 */
export async function resolveExecutionVerdict(
  supabase: SupabaseServer,
  activityId: string,
  /** One set, or per the run's athlete (lib/pace-band, flag `pace_band_setting`). */
  tolerancesArg: TolerancesArg,
  /** Persist nothing: no match rows, no cached laps (lib/auth/view-as.ts). */
  opts: { readOnly?: boolean } = {},
): Promise<ExecutionVerdict | null> {
  const { data, error } = await supabase
    .from('athlete_activities')
    .select(ACTIVITY_SELECT)
    .eq('id', activityId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;

  const row = data as unknown as ActivityRow;
  const tolerances = tolerancesOf(tolerancesArg, row.athlete_id);
  const rulesOn = await scoreRules(supabase), day = activityLocalDateStr(row.start_time);
  // Under `score_one_truth` a failed read throws: the run would get another score, or a match that is its copy's.
  const sure = { orThrow: !!rulesOn(day).oneTruth };
  // A warm-up or cool-down saved on its own (satellite.ts) is not graded against the session.
  if ((await satelliteIds(supabase, [row], sure)).has(row.id)) return verdictFor(row, null, tolerances, []);
  const matched = await ensureMatchedWorkout(supabase, row.id, row.athlete_id, { ...opts, copies: true, ...sure });
  const workout = matched?.workout ?? null;
  const laps = workout ? await ensureLaps(supabase, row, workout, !!opts.readOnly, sure.orThrow) : [];
  const since = workout ? await piecesSince(supabase, sure) : null;
  let pieces: Pieces | null = null, week: unknown = null;
  const joined = !!since && day >= since;
  if (matched && (joined || (rulesOn(day).workOnly && row.executed_workout))) {
    const { data: plan, error: planError } = await supabase.from('weekly_plans').select('parsed_workouts').eq('id', matched.weeklyPlanId).maybeSingle();
    if (planError && sure.orThrow) throw planError;
    week = plan?.parsed_workouts ?? null;
    if (joined) pieces = piecesOn(row, workout, workoutPlanForGroup(plan?.parsed_workouts, matched.groupNumber)?.workouts ?? [], await loadPieces(supabase, [row], since, sure));
  }
  const one = (await oneTruthOf(supabase, [hasStoredLaps(row.laps) ? row : { ...row, laps }], rulesOn, opts)).get(row.id);
  return one?.verdict ?? verdictFor(row, workout, tolerances, laps, pieces, rulesOn, { lane: matched?.groupNumber ?? 1, plan: week });
}
