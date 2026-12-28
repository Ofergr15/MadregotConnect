/**
 * The reads the workout book v3 routes share: thresholds, the club's week, a trainee's
 * week, the roster of trainees a coach can send to. Server-only.
 *
 * Every read here degrades rather than throws, in the same way the academy routes all do:
 * the tables are migrated by hand, and a screen that loads with a missing piece named is
 * better than one that does not load.
 */

import { withPacedFor } from './paced-for';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { readAllRows } from '@/lib/supabase/paginate';
import { resolveGroup } from '@/lib/utils';
import { isManualPlan } from '@/lib/plans/scope-server';
import { givenPlans, takenBackIds, type GivenPlanRow } from '@/lib/plans/given-plan';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { thresholdPaceSec } from './tests';
import { laneReferences, referenceFromGoal } from './senior-pick';
import { testOnlyGroupIds } from '@/lib/athletes/test-accounts';
import { PaceGroupsUnclearError, clubPaceGoals, clubPaceGroupOf, paceGroupKeyFor, type PaceGroupSource } from '@/lib/plans/pace-group';
import { lanesDiffer, type Lane } from './group-lane';
import { forNoTest, planPaceBasis, type PlanBasis } from './plan-basis';
import { extractWorkouts } from './report';
import { bodyRev } from '@/lib/plan-builder/draft-version';
import { weekVersionOf } from '@/lib/plan-builder/week-version';
import { packOn, readPackHistory } from '@/lib/groups/pack-history';
import { errorCode } from '@/lib/errors/swallowed';
import { restateSteps } from './load';
import { bandThresholdSec } from './day-send';
import { PRICING_PROTOCOLS, pricingRows, type PricingSource } from './coach-baseline';

type Supabase = ReturnType<typeof createServerClient>;

/**
 * Each trainee's threshold, sec/km, and where it came from: their newest approved 30-minute
 * test, else the coach's baseline (coach-baseline.ts `pricingRows` — the shared precedence).
 *
 * The 30-minute protocol only among tests, the composer's rule: a 2000 m effort is faster
 * than threshold, and a trainee's paces must not depend on which test they happened to run last.
 */
export async function loadThresholdSources(supabase: Supabase, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<Record<string, { sec: number; source: PricingSource } | null>> {
  const out: Record<string, { sec: number; source: PricingSource } | null> = Object.fromEntries(athleteIds.map(id => [id, null]));
  if (!athleteIds.length) return out;
  // Migration 108's `status` first, then the shape before it. Typed loosely because the two
  // selects differ by exactly that column.
  const read = (columns: string) => readAllRows<Record<string, unknown>>((from, to) => supabase
    .from('academy_tests')
    .select(columns)
    .in('athlete_id', athleteIds)
    .in('protocol', [...PRICING_PROTOCOLS])
    .order('test_date', { ascending: false }).order('id').range(from, to));
  let { data, error }: { data: any[] | null; error: unknown } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason, status');
  if (error && isMissingColumn(error)) {
    ({ data, error } = await read('athlete_id, test_date, protocol, duration_sec, distance_m, excluded_reason'));
  }
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error || !data) return out;
  for (const row of pricingRows(data as any[])) {
    if (out[row.athlete_id] != null) continue;
    const pace = thresholdPaceSec({ durationSec: row.duration_sec, distanceM: row.distance_m });
    if (pace && pace > 0) out[row.athlete_id] = { sec: Math.round(pace), source: row.source };
  }
  return out;
}

/** Each trainee's threshold, sec/km (the numbers of `loadThresholdSources`). */
export async function loadThresholds(supabase: Supabase, athleteIds: string[]): Promise<Record<string, number | null>> {
  const src = await loadThresholdSources(supabase, athleteIds);
  return Object.fromEntries(Object.entries(src).map(([id, v]) => [id, v?.sec ?? null]));
}

export async function loadLaneReferences(supabase: Supabase, opts: { orThrow?: boolean } = {}): Promise<Record<Lane, number>> {
  const { data, error } = await supabase.from('groups').select('name').eq('coach_id', COACH_ID);
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  const groups = (data || []).map((g: any) => {
    const index = resolveGroup(g.name).index;
    return { name: g.name as string | null, lane: index >= 0 ? ((index + 1) as Lane) : null };
  });
  return laneReferences(groups);
}

export interface ClubPacks {
  /** What each pack's paces in a club workout were written for, sec/km. */
  refs: Record<Lane, number>;
  /** The pack of a runner in this group; null = in none of the three. */
  laneOf: (groupId: string | null | undefined) => Lane | null;
}

/**
 * The club's three packs, numbered as the club week numbers them: by marathon goal (lib/plans/pace-group),
 * never by name. `loadLaneReferences` above goes by the name and has built-in goals behind it. Null when the
 * packs are not clear: the caller refuses, it does not guess. A failed read throws, the review group's too
 * (it would be counted as a pack).
 */
export async function loadClubPacks(supabase: Supabase): Promise<ClubPacks | null> {
  const groups = await readPackGroups(supabase);
  const refs = refsOf(groups);
  if (!refs) return null;
  return {
    refs,
    laneOf: (groupId) => {
      const key = clubPaceGroupOf(groups, groupId);
      return key && (Number(key.slice(-1)) as Lane);
    },
  };
}

/** The club's groups with their goals, the review group marked. Throws when either read fails. */
async function readPackGroups(supabase: Supabase): Promise<PaceGroupSource[]> {
  const [{ data, error }, testOnly] = await Promise.all([
    supabase.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID),
    testOnlyGroupIds(supabase, { orThrow: true }),
  ]);
  if (error) throw error;
  return ((data || []) as { id: string; pace_profile: { marathonGoal?: string | number | null } | null }[])
    .map((g) => ({ id: g.id, marathonGoal: g.pace_profile?.marathonGoal ?? null, testOnly: testOnly.has(g.id) }));
}

function refsOf(groups: PaceGroupSource[]): Record<Lane, number> | null {
  const goals = clubPaceGoals(groups);
  return goals && { 1: referenceFromGoal(goals[0] * 60), 2: referenceFromGoal(goals[1] * 60), 3: referenceFromGoal(goals[2] * 60) };
}

export interface ShownPacks {
  /** What each pack's paces were written for. Null, not clear or not read: the week is shown without them. */
  refs: Record<Lane, number> | null;
  /** Whose version of the club's week a runner in this group reads: the one their watch gets (pack-key.ts), no pack = the middle one. */
  versionOf: (groupId: string | null | undefined) => Lane;
  /** The packs could not be read: null `refs` is then not "their goals are not clear". Absent otherwise. */
  unread?: true;
}

/**
 * The same packs, for a screen: it always opens. By goal, like the send; never by a pack's name. `orThrow`: for one
 * that answers an error when something was not read. Goals that are not clear still open it.
 */
export async function loadShownPacks(supabase: Supabase, opts: { orThrow?: boolean } = {}): Promise<ShownPacks> {
  try {
    const groups = await readPackGroups(supabase);
    const packs = groups.filter((g) => !g.testOnly);
    return { refs: refsOf(groups), versionOf: (groupId) => Number(paceGroupKeyFor(packs, groupId).slice(-1)) as Lane };
  } catch (e) {
    if (opts.orThrow) throw e;
    console.error('club packs not read, the club week is shown without paces:', errorCode(e));
    return { refs: null, versionOf: () => 2, unread: true };
  }
}

/** The packs' references alone. */
export async function loadPackReferences(supabase: Supabase): Promise<Record<Lane, number> | null> {
  return (await loadClubPacks(supabase))?.refs ?? null;
}

/** The club's plan for a Sunday week — the senior groups' — or null. */
export async function loadClubWeek(supabase: Supabase, weekStart: string, opts: { orThrow?: boolean } = {}): Promise<unknown | null> {
  const { data, error } = await supabase
    .from('weekly_plans')
    .select('parsed_workouts, created_at')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart)
    .is('athlete_id', null)
    .order('created_at', { ascending: false })
    .limit(1);
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error) return null;
  return data?.[0]?.parsed_workouts ?? null;
}

/** Which version of the club's week this is, of all three packs. Means nothing to a screen, which sends it back. */
export const clubVersionOf = (club: unknown): string =>
  bodyRev(([1, 2, 3] as const).map((lane) => weekVersionOf(extractWorkouts(club, lane)))).slice(0, 16);

export interface TraineeWeek {
  planId: string | null;
  workouts: ParsedWorkout[];
  /** With `withByHand`: the weeks staff wrote for them by hand (a race), newest first. They are never `workouts`. */
  byHand?: Array<{ parsed_workouts?: unknown }>;
}

/**
 * One trainee's own plan for a week (the newest row, which is the one adherence reads).
 * `orThrow` is for a caller that WRITES the week back: to it, a week that could not be read is
 * not an empty week, or the save replaces the real one. No table or column yet stays empty.
 * A week written by hand (a race) is not their coach's week and is passed over.
 * `skipTakenBack` (B-04): so is a week the coach took back, for whoever builds on it. Whether it was is part of the read.
 */
export async function loadTraineeWeeks(
  supabase: Supabase,
  athleteIds: string[],
  weekStart: string,
  opts: { orThrow?: boolean; skipTakenBack?: boolean; withByHand?: boolean } = {},
): Promise<Record<string, TraineeWeek>> {
  const out: Record<string, TraineeWeek> = Object.fromEntries(athleteIds.map(id => [id, { planId: null, workouts: [] }]));
  if (!athleteIds.length) return out;
  const { data, error } = await supabase
    .from('weekly_plans')
    .select('id, athlete_id, week_start_date, status, parsed_workouts, created_at')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart)
    .in('athlete_id', athleteIds)
    .order('created_at', { ascending: false });
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error || !data) return out;
  let back = new Set<string>();
  if (opts.skipTakenBack) {
    try { back = await takenBackIds(supabase, (data as GivenPlanRow[]).filter(r => r.status === 'draft' && !isManualPlan(r))); }
    catch (e) { if (opts.orThrow) throw e; return out; }
  }
  for (const row of data as any[]) {
    const current = out[row.athlete_id];
    if (current && opts.withByHand && isManualPlan(row)) (current.byHand ??= []).push(row);
    if (!current || current.planId || isManualPlan(row) || back.has(row.id)) continue;
    const workouts = (row.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
    Object.assign(current, { planId: String(row.id), workouts: Array.isArray(workouts) ? workouts : [] });
  }
  return out;
}

/** A reader's weeks (null = the club) that were given to them, newest first; a race written by hand is not one. */
async function givenWeeks(supabase: Supabase, athleteId: string | null, weekStart: string): Promise<GivenPlanRow[]> {
  const q = supabase
    .from('weekly_plans')
    .select('id, week_start_date, parsed_workouts, status, created_at')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', weekStart);
  const { data, error } = await (athleteId ? q.eq('athlete_id', athleteId) : q.is('athlete_id', null)).order('created_at', { ascending: false });
  if (error && !isSchemaMissing(error)) throw error;
  const rows = ((error ? [] : data || []) as GivenPlanRow[]).map((r) => ({ ...r, athlete_id: athleteId }));
  return givenPlans(supabase, rows.filter((r) => !isManualPlan(r)));
}

/**
 * Whose paces a trainee's week is in, for a route that has the graded rows but not the
 * plan row (lib/academy/plan-basis.ts): their own plan → as stored; else the club's week at
 * the reference of the pack whose version they were graded by (report.ts: their pack when the week
 * started, by goal), restated to `thresholdSec`. Packs not clear or not read: `packsUnclear`.
 *
 * Both weeks by the report's rule (given-plan.ts): an own week that was taken back or never sent is not what they
 * were graded by. A week that could not be read throws, or the club's paces would be shown as written for them.
 */
export async function loadPlanBasis(
  supabase: Supabase,
  athleteId: string,
  weekStart: string,
  thresholdSec: number | null,
): Promise<PlanBasis> {
  const own = await givenWeeks(supabase, athleteId, weekStart);
  if (own.length) {
    return planPaceBasis({ planAthleteId: athleteId, parsedWorkouts: null, laneRefs: null, thresholdSec });
  }
  const [club, packs, group, history] = await Promise.all([
    givenWeeks(supabase, null, weekStart),
    loadShownPacks(supabase),
    supabase.from('athletes').select('group_id').eq('id', athleteId).maybeSingle(),
    readPackHistory(supabase, [athleteId]),
  ]);
  const mine = (group.data as { group_id?: string | null } | null)?.group_id ?? null;
  return planPaceBasis({
    planAthleteId: null,
    parsedWorkouts: club[0]?.parsed_workouts ?? null,
    lane: packs.versionOf(packOn(history, mine, weekStart)),
    laneRefs: group.error ? null : packs.refs,
    thresholdSec,
  });
}

/**
 * The senior (club) week a trainee with no plan of their own is following, restated to
 * THEIR threshold — the seed of their personal row when a coach plans one day of such a
 * week (launch report BL7 / N6). Without it the new row held only the day just sent, and
 * the other sessions of the week silently disappeared from the trainee (6 sessions /
 * 62.8 km became 1 / 10.2 km). Empty when there is no club week. Same lane and factor as
 * the board draws it by (loadPlanBasis / planPaceBasis) while a pack's name and goal agree; here the goal
 * decides, as in the club week. A trainee in none of the packs follows the middle pack's version, the one the
 * screens show them and their watch gets (paceGroupKeyFor), so the days the coach did not touch stay as they were.
 * Only for somebody who follows the club's week, or a coach who chose it for them (copy-week): an academy trainee
 * with no group follows none, and a caller asks that first.
 *
 * `clearPacks`, for a send of club paces: packs that are not clear throw PaceGroupsUnclearError. Without it
 * such a week is read by the pack's name, as before. A week that needs no pack (one version for this trainee,
 * and no pace to restate) does not ask about them.
 *
 * `orThrow`, for a caller that writes the seed: "could not read" is neither "no club week" nor
 * "the first group", or the trainee's new week loses its other days or takes another lane's.
 */
export async function loadSeniorSeed(
  supabase: Supabase,
  athleteId: string,
  weekStart: string,
  thresholdSec: number | null,
  /** `club`: the club's week the caller has read; absent = read here. */
  opts: { orThrow?: boolean; clearPacks?: boolean; club?: unknown } = {},
): Promise<ParsedWorkout[]> {
  const [club, group] = await Promise.all([
    opts.club ?? loadClubWeek(supabase, weekStart, opts),
    supabase.from('athletes').select('group_id, groups!group_id(name)').eq('id', athleteId).maybeSingle(),
  ]);
  if (opts.orThrow && group.error && !isSchemaMissing(group.error)) throw group.error;
  if (!club) return [];
  const mine = group.data as { group_id?: string | null; groups?: { name?: string } | null } | null;
  if (!needsPack(club, mine?.group_id ?? null, thresholdSec)) return seniorSeedWorkouts(club, null, null, thresholdSec);
  const packs = await loadClubPacks(supabase).catch((e) => {
    if ((opts.orThrow || opts.clearPacks) && !isSchemaMissing(e)) throw e;
    return null;
  });
  if (packs) return seniorSeedWorkouts(club, packs.laneOf(mine?.group_id), packs.refs, thresholdSec);
  if (opts.clearPacks) throw new PaceGroupsUnclearError();
  const byName = resolveGroup(mine?.groups?.name ?? null).index + 1;
  return seniorSeedWorkouts(club, byName >= 1 ? (byName as Lane) : null, await loadLaneReferences(supabase, opts), thresholdSec);
}

/** Does this trainee's club week depend on a pack: on which one is theirs, or on what its paces were written for? */
function needsPack(club: unknown, groupId: string | null, thresholdSec: number | null): boolean {
  const oneVersion = !groupId || Array.isArray((club as { workouts?: unknown } | null)?.workouts);
  if (!oneVersion) return true;
  const paced = (s: WorkoutStep): boolean => !!(s.targetPaceMinPerKm || s.targetPaceMaxPerKm) || (s.repeatSteps ?? []).some(paced);
  // With no test a week in one list is read by their pack's paces (plan-basis.ts).
  if (!thresholdSec) return lanesDiffer(club);
  return thresholdSec > 0 && extractWorkouts(club, 2).some((w) => (w?.steps ?? []).some(paced));
}

/** The pure half of loadSeniorSeed. No lane = the middle pack's version. */
export function seniorSeedWorkouts(
  club: unknown,
  ofLane: Lane | null,
  refs: Record<Lane, number> | null,
  thresholdSec: number | null,
): ParsedWorkout[] {
  const lane = ofLane ?? 2;
  const basis = planPaceBasis({ planAthleteId: null, parsedWorkouts: club, lane, laneRefs: refs, thresholdSec });
  return forNoTest(club, extractWorkouts(club, lane), lane, thresholdSec)
    .filter((w) => w && typeof w.dayOfWeek === 'number')
    // At their own pace only when the packs' are known: otherwise the paces are still the club's.
    .map((w) => withPacedFor({ ...w, steps: restateSteps(w.steps, basis.scale) }, refs ? thresholdSec : null));
}

export interface RosterTrainee {
  id: string;
  name: string;
  isAcademy: boolean;
  active: boolean;
  bandNumber: number | null;
  /** The band's own threshold pace (sec/km) — the no-test fallback (day-send.ts); null = none. */
  bandThresholdSec: number | null;
  hasGarmin: boolean;
}

/** Name, band and watch for a set of trainees. `orThrow`: for a caller that prices and writes a week by it. */
export async function loadTrainees(supabase: Supabase, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<RosterTrainee[]> {
  if (!athleteIds.length) return [];
  const { data, error } = await supabase
    .from('athletes')
    .select('id, name, is_academy, status, academy_band_id, garmin_auth:has_garmin')
    .in('id', athleteIds);
  if (opts.orThrow && error && !isSchemaMissing(error)) throw error;
  if (error || !data) return [];
  const bandIds = [...new Set((data as any[]).map(a => a.academy_band_id).filter(Boolean))];
  const bands: Record<string, number> = {};
  const bandPace: Record<string, number | null> = {};
  if (bandIds.length) {
    const { data: rows, error: bandError } = await supabase.from('academy_bands').select('id, band_number, pace_profile').in('id', bandIds);
    if (opts.orThrow && bandError && !isSchemaMissing(bandError)) throw bandError;
    for (const b of (rows || []) as any[]) {
      bands[b.id] = b.band_number;
      bandPace[b.id] = bandThresholdSec(b.pace_profile);
    }
  }
  return (data as any[]).map(a => ({
    id: String(a.id),
    name: String(a.name || ''),
    isAcademy: !!a.is_academy,
    active: (a.status ?? 'active') === 'active',
    bandNumber: a.academy_band_id ? bands[a.academy_band_id] ?? null : null,
    bandThresholdSec: a.academy_band_id ? bandPace[a.academy_band_id] ?? null : null,
    hasGarmin: !!a.garmin_auth,
  }));
}

/** Every active academy trainee — the manager's roster. */
export async function allAcademyTraineeIds(supabase: Supabase): Promise<string[]> {
  let res: any = await supabase
    .from('athletes')
    .select('id, is_academy, status, approved')
    .eq('coach_id', COACH_ID)
    .eq('is_academy', true);
  if (res.error && isMissingColumn(res.error)) {
    res = await supabase.from('athletes').select('id, is_academy, status').eq('coach_id', COACH_ID).eq('is_academy', true);
  }
  const { data, error } = res;
  // Not read is not an academy with nobody in it.
  if (error && !isSchemaMissing(error)) throw error;
  if (error || !data) return [];
  // An applicant still waiting for the manager (approved=false) is not a trainee (launch N12).
  return (data as any[]).filter(a => (a.status ?? 'active') === 'active' && a.approved !== false).map(a => String(a.id));
}
