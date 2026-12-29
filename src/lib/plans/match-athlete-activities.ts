import { dayLateSince, isSaturdayKey, WATCH_METHODS } from '@/lib/plan-execution/day-late';
import { keptCopies } from '@/lib/academy/twins';
import { forMatching, piecesSince, type PieceRun } from '@/lib/plan-execution/pieces';
import type { createServerClient } from '@/lib/supabase/server';
import type { GroupedWeeklyPlans, ParsedWeeklyPlan, ParsedWorkout } from '@/lib/ai/types';
import { activityLocalDateStr, israelToday } from '@/lib/utils';
import { loadPackLanes, loadPackLanesOrNone } from '@/lib/groups/pack-history';
import { matchByHourSince, speaks } from './match-by-hour';
import { matchActivityParts, type MatchableActivity } from './activity-matcher';
import { activityLocalDay } from '@/lib/utils';
import { normalizeParsedWorkouts } from './normalize-plan';
import { PLAN_STATUSES } from './plan-status';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { homeOf } from '@/lib/watch/session-day';
import { notPlannedKey } from './not-planned';
import { loadNoClubWeek, type NoClubWeek } from './club-week';
import { monitorOnlyOf } from '@/lib/watch/monitor-only';
import {
  pairByGarminWorkoutId,
  type ActivityWithGarminWorkout,
  type GarminWorkoutMatch,
} from './garmin-workout-matches';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { fetchAllRows } from '@/lib/supabase/paginate';
import {
  anyProviderPlan,
  pairByProviderPlanId,
  type ActivityWithProviderPlan,
  type AppleDeliveredWorkout,
} from '@/lib/watch/plan-matches';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * Where a match came from, best evidence first.
 *
 * `manual` is a coach's explicit decision and outranks everything. `garmin_workout`
 * is the watch's own answer — the activity carries the id of the workout it was
 * started from (see garmin-workout-matches.ts) — so it outranks `auto`, which is
 * activity-matcher.ts scoring day and distance. Ranking matters because
 * `activity_plan_matches` is unique on the activity and on the plan slot: only one
 * of the three can hold a given pair.
 */
export type MatchMethod = 'manual' | 'garmin_workout' | 'apple_workout' | 'auto';

/**
 * Every derived method is recomputed at each sync; only `manual` is preserved.
 * `apple_workout` (migration 138) is the Apple Watch twin of `garmin_workout`:
 * the run carried the plan id of the workout we scheduled (lib/watch/plan-matches.ts).
 */
export const DERIVED_METHODS: MatchMethod[] = ['auto', 'garmin_workout', 'apple_workout'];

/** Postgres: a unique constraint refused the row. */
const UNIQUE_VIOLATION = '23505';

type ActivityRow = MatchableActivity & ActivityWithGarminWorkout & ActivityWithProviderPlan & Pick<PieceRun, 'duration' | 'moving_duration' | 'activity_type' | 'source'>;

/**
 * Migration 138's `provider_plan_id`, remembered as missing for a while once a
 * select has said so, so a database without it pays one failed query per
 * instance per 10 minutes rather than one per match.
 */
const PROVIDER_PLAN_RETRY_MS = 10 * 60_000;
let providerPlanMissingUntil = 0;
/** Test seam: forget that a pre-138 database was seen (the probe is module state). */
export function resetProviderPlanProbe(): void {
  providerPlanMissingUntil = 0;
}

/**
 * The athlete's activities, with the Garmin workout id when the database has that
 * column. Falls back to the pre-092 shape rather than failing every match: without
 * the id there is simply no exact evidence to use, which is where this code was
 * before the column existed.
 */
async function loadActivities(
  supabase: SupabaseServer,
  athleteId: string,
  withPieces: boolean,
): Promise<ActivityRow[]> {
  const columns = `id, start_time, distance, activity_name${withPieces ? ', duration, moving_duration, activity_type, source' : ''}`;

  // Paged, because this said "the athlete's activities" and meant "their oldest
  // thousand". PostgREST caps a response at 1000 rows silently, and this query
  // ordered `start_time` ASCENDING — so the thousand it kept were the EARLIEST
  // rows the athlete ever recorded, and everything after that point was invisible
  // to plan matching.
  //
  // Measured on prod 2026-09-13: 14 of 23 athletes are past the cap. For Itai
  // Spiegel (3,878 rows) this query could not see a single activity after
  // 2021-10-06; Roy Roth after 2021-12-31; Eyal Shlomi after 2021-02-20; Shalev
  // Bahalul after 2023-07-18. So this week's published plan was being graded
  // against a five-year-old row set and every workout in it read as not completed.
  // Adherence sat at or near zero for exactly the club's heaviest runners while
  // looking perfectly correct for everyone under a thousand rows — which is why
  // this reads as "the plan feature is broken for the serious members only".
  //
  // `.order('id')` after `start_time` is not decoration: two runs sharing a
  // timestamp leave their relative order free, and a page boundary falling between
  // them duplicates one and drops the other. See lib/supabase/paginate.ts.
  const page = (cols: string) => (from: number, to: number) =>
    supabase
      .from('athlete_activities')
      .select(cols).or(RUNS_ONLY_OR)
      .eq('athlete_id', athleteId)
      .order('start_time', { ascending: true })
      .order('id')
      .range(from, to)
      .returns<ActivityRow[]>();

  if (Date.now() >= providerPlanMissingUntil) {
    try {
      // With what the watch ran ("10 × 1600", 165): which run of a day is the workout.
      return await fetchAllRows<ActivityRow>(page(`${columns}, garmin_workout_id, provider_plan_id, workout_title`));
    } catch (error) {
      if (!isMissingColumn(error, 'workout_title') && !isMissingColumn(error, 'provider_plan_id')) throw error;
    }
    try {
      return await fetchAllRows<ActivityRow>(page(`${columns}, garmin_workout_id, provider_plan_id`));
    } catch (error) {
      // Pre-138: no provider_plan_id. Everything below is exactly the old chain.
      if (!isMissingColumn(error, 'provider_plan_id')) throw error;
      providerPlanMissingUntil = Date.now() + PROVIDER_PLAN_RETRY_MS;
    }
  }
  try {
    return await fetchAllRows<ActivityRow>(page(`${columns}, garmin_workout_id`));
  } catch (error) {
    // Pre-092 database: no garmin_workout_id column. Fall back to the shape this
    // code had before exact attribution existed rather than failing every match.
    if (!isMissingColumn(error, 'garmin_workout_id')) throw error;
    return await fetchAllRows<ActivityRow>(page(columns));
  }
}

/**
 * The workouts pushed to this athlete for this plan, keyed for attribution.
 *
 * Returns [] — never throws — when migration 092 isn't applied: exact attribution
 * is an upgrade over the heuristic, so its absence has to degrade to the heuristic
 * rather than take plan matching down with it.
 */
async function loadDeliveries(
  supabase: SupabaseServer,
  planId: string,
  athleteId: string,
) {
  const { data, error } = await supabase
    .from('workout_deliveries')
    .select('id, garmin_workout_id, workout_key')
    .eq('plan_id', planId)
    .eq('athlete_id', athleteId)
    .not('garmin_workout_id', 'is', null)
    .neq('garmin_workout_id', '');
  if (error) {
    if (isMissingColumn(error, 'workout_key')) return [];
    throw error;
  }
  return data || [];
}

/**
 * The Apple deliveries for this plan, keyed by the plan id the phone scheduled.
 * Only asked for when one of the week's runs actually carries a plan id — so an
 * athlete with no Apple uploads (every Garmin and Strava athlete) costs nothing.
 * [] on any error: exact attribution degrades to the heuristic, never fails it.
 */
async function loadAppleDeliveries(
  supabase: SupabaseServer,
  planId: string,
  athleteId: string,
  activities: ActivityWithProviderPlan[],
): Promise<AppleDeliveredWorkout[]> {
  if (!anyProviderPlan(activities)) return [];
  const { data, error } = await supabase
    .from('workout_deliveries')
    .select('id, provider_plan_id, workout_key')
    .eq('plan_id', planId)
    .eq('athlete_id', athleteId)
    .eq('provider', 'apple')
    .not('provider_plan_id', 'is', null);
  if (error) return [];
  return (data || []) as AppleDeliveredWorkout[];
}

/**
 * Stamp the moment we learned the watch had these workouts. Best-effort by
 * design — this is a record of something that already happened, and failing to
 * write it must not cost the match it came from.
 */
async function markDeviceConfirmed(
  supabase: SupabaseServer,
  matches: Array<Pick<GarminWorkoutMatch, 'deliveryId'>>,
): Promise<void> {
  if (matches.length === 0) return;
  // `.is(..., null)` so the stamp keeps the FIRST sighting: this is when the watch
  // was known to have the workout, and re-running the matcher must not push that
  // forward to now.
  const { error } = await supabase
    .from('workout_deliveries')
    .update({ device_confirmed_at: new Date().toISOString() })
    .in('id', matches.map((match) => match.deliveryId))
    .is('device_confirmed_at', null);
  if (error && !isMissingColumn(error, 'device_confirmed_at')) {
    console.warn('Device-confirmation stamp skipped:', error.message);
  }
}

export function isMissingMatchesTable(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string } | null;
  return (
    candidate?.code === 'PGRST205' ||
    /activity_plan_matches/i.test(candidate?.message || '')
  );
}

function isGrouped(value: unknown): value is GroupedWeeklyPlans {
  const object = value as Partial<GroupedWeeklyPlans> | null;
  return Boolean(object?.group1?.workouts && object?.group2?.workouts && object?.group3?.workouts);
}

/**
 * The group's plan, normalized on the way out.
 *
 * Normalizing HERE, on the read side, is what lets the nine plan weeks that were
 * saved before the write paths normalized (see lib/plans/normalize-plan.ts) start
 * matching without a data migration: `workoutKey` is derived deterministically
 * from dayOfWeek/partIndex/partKind, so a plan normalized lazily now gets exactly
 * the key it would have been given at publish time.
 */
export function workoutPlanForGroup(value: unknown, groupNumber: number): ParsedWeeklyPlan | null {
  const normalized = normalizeParsedWorkouts(value);
  if (isGrouped(normalized)) return normalized[`group${groupNumber}` as keyof GroupedWeeklyPlans];
  const plan = normalized as ParsedWeeklyPlan | null;
  return Array.isArray(plan?.workouts) ? plan : null;
}

function dateForPlanDay(weekStart: string, dayOfWeek: number): string {
  const date = new Date(`${weekStart}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayOfWeek);
  return date.toISOString().slice(0, 10);
}

export async function groupNumberForAthlete(
  supabase: SupabaseServer,
  athleteId: string,
  /** The day being graded (YYYY-MM-DD) — the pack then, not today's. Defaults to today. */
  date: string = israelToday(),
): Promise<number> {
  const laneOn = await loadPackLanes(supabase, [athleteId]);
  return laneOn(athleteId, date);
}

/** The same, or null for somebody with no pack that day: for what is said to them as theirs. */
export async function packNumberForAthlete(supabase: SupabaseServer, athleteId: string, date: string): Promise<number | null> {
  return (await loadPackLanesOrNone(supabase, [athleteId]))(athleteId, date);
}

/**
 * Take the club's weeks out for a runner they are not for (lib/plans/club-week.ts): an academy trainee with no
 * pack that week, a youth. With no week of their own, their runs match nothing. A week before the rule keeps its club week.
 */
async function dropClubWeeksNotTheirs(
  supabase: SupabaseServer,
  athleteId: string,
  plansByWeek: Map<string, { athlete_id?: string | null }>,
): Promise<NoClubWeek> {
  const noClub = await loadNoClubWeek(supabase, [athleteId], { stored: true });
  for (const [week, plan] of plansByWeek) if (!plan.athlete_id && noClub(athleteId, week)) plansByWeek.delete(week);
  return noClub;
}

interface LateMatch { activityId: string; workoutKey: string; matchMethod: 'garmin_workout' | 'apple_workout'; evidence: unknown; deliveryId?: string; /** The other recordings of the same run (academy/twins.ts): Saturday's too, with no row of their own. */ copies: string[] }

/**
 * Saturday's workout of this plan, done the day after (row 90, plan-execution/day-late.ts): a run started from it on the
 * watch, where nothing in its own week was it. `taken`: the workouts that have a run. A tie saved before stands also when
 * the delivery it was read from is gone; one a person made, on any recording of the run, is never touched.
 * A run that arrived twice is one run: it is tied once, on the recording whose row has what the runner said, else on one that has a row, else on the kept one.
 */
async function saturdayRunOnSunday(
  supabase: SupabaseServer, athleteId: string, plan: { id: string; week_start_date: string }, workouts: ParsedWorkout[],
  activities: ActivityRow[], taken: Set<string>, since: string | null,
): Promise<LateMatch | null> {
  const sunday = dateForPlanDay(plan.week_start_date, 7);
  if (!since || sunday < since) return null;
  const free = new Set(workouts.flatMap((w) => (w.workoutKey && isSaturdayKey(w.workoutKey) && !taken.has(w.workoutKey) ? [w.workoutKey] : [])));
  const recorded = free.size ? activities.filter((a) => activityLocalDateStr(a.start_time) === sunday) : [];
  const runs = recorded.filter((a) => a.garmin_workout_id || a.provider_plan_id);
  if (!runs.length) return null;
  const kept = keptCopies(recorded.map((a) => ({ ...a, athlete_id: athleteId })));
  const keptOf = (id: string) => kept.get(id) ?? id;
  const read = (columns: string) => supabase.from('activity_plan_matches').select(columns).in('activity_id', recorded.map((r) => r.id));
  let { data, error } = await read('activity_id, weekly_plan_id, workout_key, match_method, evidence, ran_lane');
  if (error && isMissingColumn(error, 'ran_lane')) ({ data, error } = await read('activity_id, weekly_plan_id, workout_key, match_method, evidence'));
  if (error && !isMissingMatchesTable(error)) throw error;
  const stored = new Map(((data || []) as unknown as Array<{ activity_id: string; weekly_plan_id: string; workout_key: string; match_method: string; evidence: unknown; ran_lane?: number | null }>).map((m) => [m.activity_id, m]));
  const byHand = new Set([...stored.values()].filter((m) => m.match_method === 'manual').map((m) => keptOf(m.activity_id)));
  const open = runs.filter((r) => !byHand.has(keptOf(r.id)));
  const tied = (id: string): Pick<LateMatch, 'activityId' | 'copies'> => {
    const same = recorded.map((r) => r.id).filter((x) => keptOf(x) === keptOf(id));
    const list = [keptOf(id), ...same];
    const activityId = list.find((x) => stored.get(x)?.ran_lane != null) ?? list.find((x) => stored.has(x)) ?? keptOf(id);
    return { activityId, copies: same.filter((x) => x !== activityId) };
  };
  const garmin = pairByGarminWorkoutId(open, await loadDeliveries(supabase, plan.id, athleteId)).find((m) => free.has(m.workoutKey));
  if (garmin) {
    return { ...tied(garmin.activityId), workoutKey: garmin.workoutKey, matchMethod: 'garmin_workout', deliveryId: garmin.deliveryId,
      evidence: { reason: 'garmin_workout_id', garminWorkoutId: garmin.garminWorkoutId, deliveryId: garmin.deliveryId } };
  }
  const apple = pairByProviderPlanId(open, await loadAppleDeliveries(supabase, plan.id, athleteId, open)).find((m) => free.has(m.workoutKey));
  if (apple) {
    return { ...tied(apple.activityId), workoutKey: apple.workoutKey, matchMethod: 'apple_workout', deliveryId: apple.deliveryId,
      evidence: { reason: 'provider_plan_id', providerPlanId: apple.providerPlanId, deliveryId: apple.deliveryId } };
  }
  for (const r of recorded) {
    const m = byHand.has(keptOf(r.id)) ? undefined : stored.get(r.id);
    if (m?.weekly_plan_id === plan.id && free.has(m.workout_key) && WATCH_METHODS.includes(m.match_method)) {
      return { ...tied(r.id), workoutKey: m.workout_key, matchMethod: m.match_method as LateMatch['matchMethod'], evidence: m.evidence };
    }
  }
  return null;
}
/** With Saturday's late runs on, a week is looked at before the one after it: that one gets only the runs that are left. */
const inOrder = <T extends { week_start_date: string }>(plans: Iterable<T>, since: string | null): T[] =>
  (since ? [...plans].sort((a, b) => a.week_start_date.localeCompare(b.week_start_date)) : [...plans]);

export type ComputedActivityMatch = {
  weeklyPlanId: string;
  workoutKey: string;
  groupNumber: number;
  score: number;
  /** 'garmin_workout' when the watch itself named the workout; see MatchMethod. */
  matchMethod: Exclude<MatchMethod, 'manual'>;
  workout: ParsedWorkout;
};

/**
 * Same-week pairing without writing activity_plan_matches. Used when that
 * table has not been applied yet, and as the source for persist.
 */
export async function findComputedActivityMatch(
  supabase: SupabaseServer,
  activityId: string,
  athleteId: string,
): Promise<ComputedActivityMatch | null> {
  const { data: planRows, error: planError } = await supabase
    .from('weekly_plans')
    .select('id, week_start_date, athlete_id, parsed_workouts, created_at')
    .in('status', PLAN_STATUSES)
    .or(`athlete_id.eq.${athleteId},athlete_id.is.null`)
    .order('created_at', { ascending: false });
  if (planError) throw planError;

  const plansByWeek = new Map<string, (typeof planRows)[number]>();
  for (const plan of planRows || []) {
    const current = plansByWeek.get(plan.week_start_date);
    if (!current || (!current.athlete_id && plan.athlete_id === athleteId)) {
      plansByWeek.set(plan.week_start_date, plan);
    }
  }
  await dropClubWeeksNotTheirs(supabase, athleteId, plansByWeek);
  if (plansByWeek.size === 0) return null;

  const since = await piecesSince(supabase);
  const lateSince = await dayLateSince(supabase);
  const hourSince = await matchByHourSince(supabase);
  const [activities, laneOn] = await Promise.all([
    loadActivities(supabase, athleteId, !!since || !!lateSince),
    loadPackLanes(supabase, [athleteId]),
  ]);
  // The pack the runner was in on the day of THIS run (migration 145), not today's.
  const target = activities.find((activity) => activity.id === activityId);
  const groupNumber = laneOn(athleteId, target ? activityLocalDateStr(target.start_time) : israelToday());

  for (const plan of inOrder(plansByWeek.values(), lateSince)) {
    const groupPlan = workoutPlanForGroup(plan.parsed_workouts, groupNumber);
    if (!groupPlan) continue;
    const weekEnd = dateForPlanDay(plan.week_start_date, 6);
    const weekActivities = activities.filter((activity) => {
      const date = activityLocalDateStr(activity.start_time);
      return date >= plan.week_start_date && date <= weekEnd;
    });

    // Garmin's own attribution first, on the same precedence as the persisting
    // path — otherwise the run-chat and the coach's match panel could disagree
    // about the same activity, one showing a scored guess and the other the fact.
    const garminPairs = pairByGarminWorkoutId(
      weekActivities,
      await loadDeliveries(supabase, plan.id, athleteId),
    );
    const confirmed = garminPairs.find((match) => match.activityId === activityId);
    if (confirmed) {
      const workout = groupPlan.workouts.find(
        (candidate: ParsedWorkout) => candidate.workoutKey === confirmed.workoutKey,
      );
      if (workout) {
        return {
          weeklyPlanId: plan.id,
          workoutKey: confirmed.workoutKey,
          groupNumber,
          score: 100,
          matchMethod: 'garmin_workout',
          workout,
        };
      }
    }

    const appleConfirmed = pairByProviderPlanId(
      weekActivities,
      await loadAppleDeliveries(supabase, plan.id, athleteId, weekActivities),
    ).find((match) => match.activityId === activityId);
    if (appleConfirmed) {
      const workout = groupPlan.workouts.find(
        (candidate: ParsedWorkout) => candidate.workoutKey === appleConfirmed.workoutKey,
      );
      if (workout) {
        return {
          weeklyPlanId: plan.id,
          workoutKey: appleConfirmed.workoutKey,
          groupNumber,
          score: 100,
          matchMethod: 'apple_workout',
          workout,
        };
      }
    }

    // As the persisting path: the watch's own matches hold their runs and sessions, and
    // their days are done — an extra run on one of them does not move to the next day.
    const heldRuns = new Set(garminPairs.map((match) => match.activityId));
    const heldKeys = new Set(garminPairs.map((match) => match.workoutKey));
    const keyOf = new Map(garminPairs.map((match) => [match.activityId, match.workoutKey]));
    const matches = matchActivityParts(
      forMatching(weekActivities.filter((activity) => !heldRuns.has(activity.id)), weekActivities, groupPlan.workouts, since, (id) => keyOf.get(id)),
      groupPlan.workouts.filter((workout: ParsedWorkout) => !workout.workoutKey || !heldKeys.has(workout.workoutKey)),
      undefined,
      { byHour: speaks(hourSince, plan.week_start_date), doneDays: weekActivities.filter((activity) => heldRuns.has(activity.id)).map((activity) => activityLocalDay(activity.start_time)), week: groupPlan.workouts },
    );
    const hit = matches.find((match) => match.activityId === activityId);
    if (!hit && target && activityLocalDateStr(target.start_time) === dateForPlanDay(plan.week_start_date, 7)) {
      const late = await saturdayRunOnSunday(supabase, athleteId, plan, groupPlan.workouts, activities, new Set([...heldKeys, ...matches.map((match) => match.workoutKey)]), lateSince);
      const workout = late && (late.activityId === activityId || late.copies.includes(activityId)) ? groupPlan.workouts.find((candidate: ParsedWorkout) => candidate.workoutKey === late.workoutKey) : undefined;
      if (late && workout) return { weeklyPlanId: plan.id, workoutKey: late.workoutKey, groupNumber, score: 100, matchMethod: late.matchMethod, workout };
    }
    if (!hit) continue;
    const workout = groupPlan.workouts.find(
      (candidate: ParsedWorkout) => candidate.workoutKey === hit.workoutKey,
    );
    if (!workout) continue;
    return {
      weeklyPlanId: plan.id,
      workoutKey: hit.workoutKey,
      groupNumber,
      score: hit.score,
      matchMethod: 'auto',
      workout,
    };
  }
  return null;
}

interface PairingRow {
  activity_id: string;
  athlete_id: string;
  weekly_plan_id: string;
  workout_key: string;
  group_number: number;
  match_method: string;
  score: number;
  evidence: unknown;
}

/** One text for the same content: jsonb gives its keys back in an order of its own. */
const sameText = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x)) ?? 'null';

/**
 * The week's derived rows brought to `rows` where they stand. "I ran with pack N" (`ran_lane`, migration 221) is the
 * runner's own word and lives on the row: it was read, the rows deleted and written again with it, so a read or a write
 * that failed lost it. Now a run that keeps its row keeps its mark, and it is not even read. Rows of runs that are not
 * paired any more go. `fresh`: the runs with no row yet, for the caller to insert. `refused`: tied elsewhere meanwhile.
 */
async function updatePairings(supabase: SupabaseServer, athleteId: string, planId: string, rows: PairingRow[]): Promise<{ fresh: PairingRow[]; refused: Set<string> }> {
  const refused = new Set<string>();
  const { data, error: readError } = await supabase
    .from('activity_plan_matches')
    .select('id, activity_id, workout_key, group_number, match_method, score, evidence')
    .eq('athlete_id', athleteId)
    .eq('weekly_plan_id', planId)
    .in('match_method', DERIVED_METHODS);
  if (readError) {
    if (isMissingMatchesTable(readError)) return { fresh: rows, refused };
    throw readError;
  }
  const stored = (data || []) as Array<Omit<PairingRow, 'athlete_id' | 'weekly_plan_id'> & { id: string }>;
  if (!stored.length) return { fresh: rows, refused };
  // Never a row a coach has taken in hand since it was read, nor one another sync has moved to another plan.
  const derived = (ids: string[], values: Record<string, unknown>) => supabase
    .from('activity_plan_matches').update(values).in('id', ids).eq('weekly_plan_id', planId).in('match_method', DERIVED_METHODS).select('id');

  const wanted = new Map(rows.map((row) => [row.activity_id, row]));
  const gone = stored.filter((row) => !wanted.has(row.activity_id)).map((row) => row.id);
  if (gone.length) {
    const { error } = await supabase.from('activity_plan_matches').delete().in('id', gone).eq('weekly_plan_id', planId).in('match_method', DERIVED_METHODS);
    if (error) throw error;
  }

  const kept = stored.filter((row) => wanted.has(row.activity_id));
  if (kept.length) {
    // The pack it was graded by (migration 227) is worked out again on the next read, as on a new row.
    const { error } = await derived(kept.map((row) => row.id), { resolved_lane: null, lane_source: null });
    if (error && !isMissingColumn(error, 'resolved_lane') && !isMissingColumn(error, 'lane_source')) throw error;
  }
  const changed = kept.filter((row) => {
    const to = wanted.get(row.activity_id)!;
    return row.workout_key !== to.workout_key || row.group_number !== to.group_number || row.match_method !== to.match_method
      || Number(row.score) !== Number(to.score) || sameText(row.evidence) !== sameText(to.evidence);
  });
  // A session holds one run. Two runs that change places: the one in the way steps aside first, on a key that says "no
  // workout" to every reader, so a write that then fails costs the pairing until the next sync and not the mark.
  const keysTo = new Map(changed.map((row) => [wanted.get(row.activity_id)!.workout_key, row.id]));
  for (const row of changed) {
    if (!keysTo.has(row.workout_key) || keysTo.get(row.workout_key) === row.id) continue;
    const { error } = await derived([row.id], { workout_key: notPlannedKey(row.activity_id) });
    if (error) throw error;
  }
  for (const row of changed) {
    const to = wanted.get(row.activity_id)!;
    const { data: hit, error } = await derived([row.id], {
      workout_key: to.workout_key, group_number: to.group_number, match_method: to.match_method, score: to.score, evidence: to.evidence,
    });
    if (error && error.code !== UNIQUE_VIOLATION) throw error;
    if (error || !hit?.length) refused.add(row.activity_id);
  }
  const has = new Set(kept.map((row) => row.activity_id));
  return { fresh: rows.filter((row) => !has.has(row.activity_id)), refused };
}

/** `own_week_takes_run`: weeks before this one keep the ties, and the grades, that people have already seen. */
export const OWN_WEEK_TAKES_RUN_FROM = '2026-12-27';

/**
 * The club's switch, or the trainee's own mark "their plan is written outside the system" (lib/watch/monitor-only.ts): the club's week
 * does not judge them, so a run that stayed tied to it had no stored match at all, though the week written for them has its workout.
 * Marks that were not read are no mark: the next sync moves the run.
 */
async function ownWeekTakesRun(supabase: SupabaseServer, athleteId: string): Promise<boolean> {
  if (await clubSwitchOn('own_week_takes_run', supabase)) return true;
  return monitorOnlyOf(supabase, [athleteId]).then((marked) => marked.has(athleteId), () => false);
}

/**
 * Of these runs, the ones an own week takes from the club's: tied by the matcher or the watch, never by a person, to the
 * club's plan of the same week. Another own plan is not in `clubPlanIds`, so its runs are not here. A failed read throws:
 * nothing has been written yet.
 *
 * Not while the day of the club's workout is not over, by the plan or by what was sent (a workout that was moved keeps the
 * key of its first day): until then the tie is what says that a workout still on the watch was already run, and the
 * clean-ups (club-week-cleanup.ts, watch/cancelled-off.ts) take off one with no tie. A sync after that day moves it.
 */
async function clubTiesToTake(supabase: SupabaseServer, athleteId: string, weekStart: string, runIds: string[], clubPlanIds: string[]): Promise<Set<string>> {
  if (!runIds.length || !clubPlanIds.length || !(await ownWeekTakesRun(supabase, athleteId))) return new Set();
  const { data, error } = await supabase.from('activity_plan_matches').select('activity_id, weekly_plan_id, workout_key')
    .eq('athlete_id', athleteId).in('weekly_plan_id', clubPlanIds).in('activity_id', runIds).in('match_method', DERIVED_METHODS);
  if (error && !isMissingMatchesTable(error)) throw error;
  const today = israelToday();
  // A key that does not say its day: the week's last day.
  const ties = ((data || []) as Array<{ activity_id: string; weekly_plan_id: string; workout_key: string | null }>)
    .filter((row) => dateForPlanDay(weekStart, homeOf(row.workout_key) ?? 6) < today);
  if (!ties.length) return new Set();
  const { data: ahead, error: aheadError } = await supabase.from('workout_deliveries').select('plan_id, workout_key')
    .eq('athlete_id', athleteId).in('plan_id', clubPlanIds).gte('workout_date', today);
  if (aheadError) throw aheadError;
  const onWatch = new Set(((ahead || []) as Array<{ plan_id: string; workout_key: string | null }>).map((row) => `${row.plan_id}|${row.workout_key}`));
  return new Set(ties.filter((row) => !onWatch.has(`${row.weekly_plan_id}|${row.workout_key}`)).map((row) => row.activity_id));
}

/** One row, in one statement, and only if the runner has not said "I ran with pack N" on it, also since it was read. */
async function dropClubTie(supabase: SupabaseServer, athleteId: string, activityId: string, clubPlanIds: string[]): Promise<void> {
  const drop = () => supabase.from('activity_plan_matches').delete()
    .eq('athlete_id', athleteId).eq('activity_id', activityId).in('weekly_plan_id', clubPlanIds).in('match_method', DERIVED_METHODS);
  let { error } = await drop().is('ran_lane', null);
  if (error && isMissingColumn(error, 'ran_lane')) ({ error } = await drop());
  if (error) throw error;
}

/**
 * Those runs' rows moved to the own week. Each is ONE update of its row, straight to its new workout: it is never deleted
 * and written again, nor kept on a key of no workout, so a failure leaves the run on the club's workout or on its new one,
 * never on neither. What the runner said of it (`ran_lane`) stays on the row. A run the own week has no workout for has its
 * row taken off, like every run outside the plan; but not where the runner said which pack they ran it with: that is their word
 * on the club's workout, and it stays tied there.
 * The answer: the runs whose new workout is still held by another run's row. They stay on the club's until updatePairings
 * has put the own week's rows in order, and are moved then.
 */
async function moveClubTies(supabase: SupabaseServer, athleteId: string, planId: string, clubPlanIds: string[], take: Set<string>, rows: PairingRow[]): Promise<Set<string>> {
  const wanted = new Map(rows.map((row) => [row.activity_id, row]));
  const waiting = new Set<string>();
  for (const id of take) {
    const to = wanted.get(id);
    if (!to) { await dropClubTie(supabase, athleteId, id, clubPlanIds); continue; }
    // The pack it was graded by (migration 227) was of the club's workout: worked out again on the next read.
    const values = { weekly_plan_id: planId, workout_key: to.workout_key, group_number: to.group_number, match_method: to.match_method, score: to.score, evidence: to.evidence };
    const move = (more: Record<string, null>) => supabase.from('activity_plan_matches').update({ ...values, ...more })
      .eq('athlete_id', athleteId).eq('activity_id', id).in('weekly_plan_id', clubPlanIds).in('match_method', DERIVED_METHODS);
    let { error } = await move({ resolved_lane: null, lane_source: null });
    if (error && (isMissingColumn(error, 'resolved_lane') || isMissingColumn(error, 'lane_source'))) ({ error } = await move({}));
    if (error?.code === UNIQUE_VIOLATION) waiting.add(id);
    else if (error) throw error;
  }
  return waiting;
}

/**
 * Recomputes automatic matches for every published plan that overlaps the
 * athlete's stored activities. Manual overrides remain untouched.
 */
export async function matchAthleteActivities(
  supabase: SupabaseServer,
  athleteId: string,
): Promise<{ matched: number; plans: number }> {
  const { data: planRows, error: planError } = await supabase
    .from('weekly_plans')
    .select('id, week_start_date, athlete_id, parsed_workouts, created_at')
    .in('status', PLAN_STATUSES)
    .or(`athlete_id.eq.${athleteId},athlete_id.is.null`)
    .order('created_at', { ascending: false });
  if (planError) throw planError;

  // One plan per week: an athlete-specific plan wins over the group plan.
  const plansByWeek = new Map<string, (typeof planRows)[number]>();
  for (const plan of planRows || []) {
    const current = plansByWeek.get(plan.week_start_date);
    if (!current || (!current.athlete_id && plan.athlete_id === athleteId)) {
      plansByWeek.set(plan.week_start_date, plan);
    }
  }
  const noClub = await dropClubWeeksNotTheirs(supabase, athleteId, plansByWeek);
  if (plansByWeek.size === 0) return { matched: 0, plans: 0 };

  const since = await piecesSince(supabase);
  const lateSince = await dayLateSince(supabase);
  const hourSince = await matchByHourSince(supabase);
  const [activities, laneOn] = await Promise.all([
    loadActivities(supabase, athleteId, !!since || !!lateSince),
    loadPackLanes(supabase, [athleteId]),
  ]);
  const startById = new Map(activities.map((activity) => [activity.id, activity.start_time]));
  // Which plan each run is already tied to. A run holds one pairing (unique on activity_id), so one tied to another
  // plan of its week refused the insert of the whole week, for good: a trainee whose own week was written after their
  // first run of it had none of its runs saved. Read before anything is deleted.
  const planOfRun = new Map((await fetchAllRows<{ activity_id: string; weekly_plan_id: string }>((from, to) => supabase
    .from('activity_plan_matches')
    .select('activity_id, weekly_plan_id')
    .eq('athlete_id', athleteId)
    .order('id')
    .range(from, to),
  ).catch((error) => { if (!isMissingMatchesTable(error)) throw error; return []; })).map((row) => [row.activity_id, row.weekly_plan_id]));
  let matched = 0;
  // Saturday's by now, in this sync: the week after must not take them back.
  const takenLate = new Set<string>();

  for (const plan of inOrder(plansByWeek.values(), lateSince)) {
    // Which copy the week's slots come from: the pack at the week's start. The
    // copies share every slot and shape (only paces differ), so a move mid-week
    // changes no pairing — what it changes is each row's group_number below, which
    // the activity page grades against, and that is the pack on the run's own day.
    const groupNumber = laneOn(athleteId, plan.week_start_date);
    const groupOn = (activityId: string) => {
      const start = startById.get(activityId);
      return start ? laneOn(athleteId, activityLocalDateStr(start)) : groupNumber;
    };
    const groupPlan = workoutPlanForGroup(plan.parsed_workouts, groupNumber);
    if (!groupPlan) continue;

    const weekEnd = dateForPlanDay(plan.week_start_date, 6);
    const weekActivities = activities.filter((activity) => {
      const date = activityLocalDateStr(activity.start_time);
      return date >= plan.week_start_date && date <= weekEnd;
    });

    const { data: manualMatches, error: manualError } = await supabase
      .from('activity_plan_matches')
      .select('activity_id, workout_key')
      .eq('athlete_id', athleteId)
      .eq('weekly_plan_id', plan.id)
      .eq('match_method', 'manual');
    if (manualError) {
      if (!isMissingMatchesTable(manualError)) throw manualError;
    }

    const manualActivityIds = new Set((manualMatches || []).map((match) => match.activity_id));
    // A run holds one match (unique on activity_id). Before S37 these runs were matched to the club's week, and
    // that row would block the week written for the runner since. Only their own derived rows, only these runs;
    // a match staff made by hand stays, and holds its run. Never in a week before the rule: its rows are its scores.
    const clubTiesGone = weekActivities.length > 0 && noClub(athleteId, plan.week_start_date);
    const runIds = weekActivities.map((activity) => activity.id).filter((id) => !takenLate.has(id));
    if (clubTiesGone) {
      const { data: held, error: heldError } = await supabase
        .from('activity_plan_matches')
        .select('activity_id')
        .eq('athlete_id', athleteId)
        .neq('weekly_plan_id', plan.id)
        .eq('match_method', 'manual')
        .in('activity_id', runIds);
      if (heldError && !isMissingMatchesTable(heldError)) throw heldError;
      for (const row of (held || []) as Array<{ activity_id: string }>) manualActivityIds.add(row.activity_id);
      // They are taken off below, once all of the week has been read. Those runs are free for this plan, not "tied to another one" below.
      const byHand = new Set(((held || []) as Array<{ activity_id: string }>).map((row) => row.activity_id));
      for (const id of runIds) if (!byHand.has(id)) planOfRun.delete(id);
    }
    const manualWorkoutKeys = new Set((manualMatches || []).map((match) => match.workout_key));

    // A run tied to another plan keeps its place there, and the mark its runner already saw; the week's other runs
    // are saved. Only for a week that is on or ended in the last 7 days: an older one stays as it is, unless its club
    // ties were taken off just above, or those runs would stay with no plan.
    const tiedElsewhere = weekActivities.filter((activity) => !takenLate.has(activity.id) && (planOfRun.get(activity.id) ?? plan.id) !== plan.id);
    // The trainee's own week, published after a run of it was tied to the club's: the run is the own week's (`own_week_takes_run`).
    const clubPlanIds = plan.athlete_id === athleteId && plan.week_start_date >= OWN_WEEK_TAKES_RUN_FROM && dateForPlanDay(plan.week_start_date, 13) >= israelToday()
      ? (planRows || []).filter((row) => !row.athlete_id && row.week_start_date === plan.week_start_date).map((row) => row.id as string) : [];
    const take = await clubTiesToTake(supabase, athleteId, plan.week_start_date, tiedElsewhere.filter((activity) => clubPlanIds.includes(planOfRun.get(activity.id)!)).map((activity) => activity.id), clubPlanIds);
    for (const id of take) planOfRun.set(id, plan.id);
    const held = weekActivities.filter((activity) => (planOfRun.get(activity.id) ?? plan.id) !== plan.id);
    if (held.length && !clubTiesGone && dateForPlanDay(plan.week_start_date, 13) < israelToday()) continue;
    for (const activity of held) manualActivityIds.add(activity.id);

    // Garmin's own attribution, for the activities a coach hasn't already spoken
    // for. Only keys this group's plan actually still contains: a delivery survives
    // an edit to the plan it came from, and a match pointing at a workout that is
    // no longer there resolves to nothing for every reader.
    const confirmed = pairByGarminWorkoutId(
      weekActivities.filter((activity) => !manualActivityIds.has(activity.id)),
      await loadDeliveries(supabase, plan.id, athleteId),
    ).filter(
      (match) =>
        !manualWorkoutKeys.has(match.workoutKey) &&
        groupPlan.workouts.some(
          (workout: ParsedWorkout) => workout.workoutKey === match.workoutKey,
        ),
    );

    // The Apple Watch's own attribution, on what is still unclaimed. Same rules
    // as the Garmin one above; the two can't both hold a run (one source each).
    const garminClaimedActivities = new Set(confirmed.map((match) => match.activityId));
    const garminClaimedKeys = new Set(confirmed.map((match) => match.workoutKey));
    const appleCandidates = weekActivities.filter(
      (activity) => !manualActivityIds.has(activity.id) && !garminClaimedActivities.has(activity.id),
    );
    const appleConfirmed = pairByProviderPlanId(
      appleCandidates,
      await loadAppleDeliveries(supabase, plan.id, athleteId, appleCandidates),
    ).filter(
      (match) =>
        !manualWorkoutKeys.has(match.workoutKey) &&
        !garminClaimedKeys.has(match.workoutKey) &&
        groupPlan.workouts.some(
          (workout: ParsedWorkout) => workout.workoutKey === match.workoutKey,
        ),
    );

    const claimedActivityIds = new Set([
      ...manualActivityIds,
      ...confirmed.map((match) => match.activityId),
      ...appleConfirmed.map((match) => match.activityId),
    ]);
    const claimedWorkoutKeys = new Set([
      ...manualWorkoutKeys,
      ...confirmed.map((match) => match.workoutKey),
      ...appleConfirmed.map((match) => match.workoutKey),
    ]);

    // One workout recorded in pieces is matched by the length of the whole (plan-execution/pieces.ts).
    const availableActivities = forMatching(
      weekActivities.filter((activity) => !claimedActivityIds.has(activity.id)), weekActivities, groupPlan.workouts, since, () => null,
    );
    const availableWorkouts = groupPlan.workouts.filter(
      (workout: ParsedWorkout) =>
        workout.workoutKey && !claimedWorkoutKeys.has(workout.workoutKey),
    );
    // The days already run by a claimed match: an extra run on one of them does not move
    // to the day next to it (activity-matcher, two passes).
    const doneDays = weekActivities
      .filter((activity) => claimedActivityIds.has(activity.id))
      .map((activity) => activityLocalDay(activity.start_time));
    const heuristic = matchActivityParts(availableActivities, availableWorkouts, undefined, { doneDays, week: groupPlan.workouts, byHour: speaks(hourSince, plan.week_start_date) });
    const late = await saturdayRunOnSunday(supabase, athleteId, plan, groupPlan.workouts, activities, new Set([...claimedWorkoutKeys, ...heuristic.map((match) => match.workoutKey)]), lateSince);

    const rows = [
      ...confirmed.map((match) => ({
        activity_id: match.activityId,
        athlete_id: athleteId,
        weekly_plan_id: plan.id,
        workout_key: match.workoutKey,
        group_number: groupOn(match.activityId),
        match_method: 'garmin_workout',
        // Not a score: nothing was estimated. 100 so any reader ordering or
        // thresholding by score treats it as the strongest evidence there is.
        score: 100,
        evidence: {
          reason: 'garmin_workout_id',
          garminWorkoutId: match.garminWorkoutId,
          deliveryId: match.deliveryId,
        },
      })),
      ...appleConfirmed.map((match) => ({
        activity_id: match.activityId,
        athlete_id: athleteId,
        weekly_plan_id: plan.id,
        workout_key: match.workoutKey,
        group_number: groupOn(match.activityId),
        match_method: 'apple_workout',
        score: 100,
        evidence: {
          reason: 'provider_plan_id',
          providerPlanId: match.providerPlanId,
          deliveryId: match.deliveryId,
        },
      })),
      ...heuristic.map((match) => ({
        activity_id: match.activityId,
        athlete_id: athleteId,
        weekly_plan_id: plan.id,
        workout_key: match.workoutKey,
        group_number: groupOn(match.activityId),
        match_method: 'auto',
        score: match.score,
        evidence: match.evidence,
      })),
      ...(late ? [{
        activity_id: late.activityId,
        athlete_id: athleteId,
        weekly_plan_id: plan.id,
        workout_key: late.workoutKey,
        group_number: groupOn(late.activityId),
        match_method: late.matchMethod,
        score: 100,
        evidence: late.evidence,
      }] : []),
    ];
    // Everything is read by now: a read that fails has changed nothing.
    if (clubTiesGone) {
      const { error: staleError } = await supabase
        .from('activity_plan_matches')
        .delete()
        .eq('athlete_id', athleteId)
        .neq('weekly_plan_id', plan.id)
        .in('activity_id', runIds)
        .in('match_method', DERIVED_METHODS);
      if (staleError && !isMissingMatchesTable(staleError)) throw staleError;
    }
    if (late) {
      // The week after may have the run by now. Its row moves here and keeps what the runner said of it, on a key of no
      // workout until updatePairings gives it Saturday's.
      if ((planOfRun.get(late.activityId) ?? plan.id) !== plan.id) {
        const { error: moveError } = await supabase.from('activity_plan_matches')
          .update({ weekly_plan_id: plan.id, workout_key: notPlannedKey(late.activityId) })
          .eq('activity_id', late.activityId).in('match_method', DERIVED_METHODS);
        if (moveError) throw moveError;
      }
      planOfRun.set(late.activityId, plan.id);
      takenLate.add(late.activityId);
      for (const id of late.copies) { planOfRun.set(id, plan.id); takenLate.add(id); }
    }
    const waiting = await moveClubTies(supabase, athleteId, plan.id, clubPlanIds, take, rows);
    const { fresh, refused } = await updatePairings(supabase, athleteId, plan.id, rows);
    // Still held (a coach's hand, another sync): the run stays on the club's.
    if (waiting.size) for (const id of await moveClubTies(supabase, athleteId, plan.id, clubPlanIds, waiting, rows)) refused.add(id);
    const insertRows = fresh.filter((row) => !waiting.has(row.activity_id));
    if (!rows.length) continue;

    const { error: insertError } = insertRows.length ? await supabase.from('activity_plan_matches').insert(insertRows) : { error: null };
    if (insertError?.code === UNIQUE_VIOLATION) {
      // Tied to something since it was read (another sync, a coach's hand). One clash refuses the whole insert, so row
      // by row: it costs that run only. Asked before "no such table": the clash names the table too.
      for (const row of insertRows) {
        const { error } = await supabase.from('activity_plan_matches').insert([row]);
        if (error && error.code !== UNIQUE_VIOLATION) throw error;
        if (error) refused.add(row.activity_id);
      }
    } else if (insertError) {
      if (isMissingMatchesTable(insertError)) {
        matched += rows.length;
        continue;
      }
      throw insertError;
    }
    if (refused.size) console.warn(`Plan matching: ${refused.size} of ${rows.length} runs of plan ${plan.id} are tied elsewhere, not saved`);
    const saved = rows.filter((row) => !refused.has(row.activity_id));
    await markDeviceConfirmed(supabase, [...confirmed, ...appleConfirmed, ...(late?.deliveryId ? [{ deliveryId: late.deliveryId }] : [])]);
    await applyApprovedNames(supabase, plan.parsed_workouts, saved, late ? [...weekActivities, ...activities.filter((a) => a.id === late.activityId)] : weekActivities);
    matched += saved.length;
  }

  return { matched, plans: plansByWeek.size };
}

/**
 * The session name the staff approved when the plan came in (ParsedWorkout.workoutName,
 * Ofer 10-23: "confirm the names with us when the plan is entered") replaces the title the
 * laps spelled — but only on a run that HAS one: workout_title present means "a run with
 * repeats" to the matcher, so an easy run is never given a title it did not earn.
 */
async function applyApprovedNames(
  supabase: SupabaseServer,
  parsed: unknown,
  rows: Array<{ activity_id: string; workout_key: string; group_number: number | null }>,
  activities: Array<{ id: string; workout_title?: string | null }>,
): Promise<void> {
  const byId = new Map(activities.map((a) => [a.id, a]));
  for (const row of rows) {
    const act = byId.get(row.activity_id);
    if (!act?.workout_title) continue;
    const plan = workoutPlanForGroup(parsed, row.group_number ?? 1);
    const name = plan?.workouts.find((w: ParsedWorkout) => w.workoutKey === row.workout_key)?.workoutName?.trim();
    if (!name || name === act.workout_title) continue;
    await supabase.from('athlete_activities').update({ workout_title: name }).eq('id', row.activity_id);
  }
}
