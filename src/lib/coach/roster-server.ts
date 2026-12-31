/**
 * The query layer behind GET /api/coach/roster — one payload for סקירה and רצים.
 *
 * Grading is not re-implemented: plans go through `extractWorkouts` /
 * `plannedForWeek` (report.ts, same lane resolution as the compliance table),
 * every week through `assessWeek` with the coach's tolerances and the matcher's
 * attribution, and a quality session's pace through `resolveDominantPace` — the
 * function the feed badge and the run detail use — on stored laps and the
 * watch's own step list. The rules that turn those grades into flags are in
 * `attention.ts` (pure, tested).
 *
 * Every read is paged or bounded (Supabase caps a select at 1000 rows and
 * reports the cut as success). Kilometres come from `fetchWeeklyVolume`, never
 * from `weekly_km_snapshots`.
 */

import { breakFields, settled, type Break, type BreakType } from '@/lib/athletes/away';
import type { createServerClient } from '@/lib/supabase/server';
import { joinedOn, plannedSince } from '@/lib/athletes/joined';
import { COACH_ID } from '@/lib/constants';
import {
  activityLocalDateStr, activityWeekOfPlanWeek, addDaysToDateStr, getActivityWeekStart, israelDateAnchor, MONDAY_WEEK, SUNDAY_WEEK,
  israelToday, memberPackName, planWeekStartOf, resolveGroup, shiftWeekStart, type WeekStartDay,
} from '@/lib/utils';
import { dayLateSince, lateRuns, runsOfWeek } from '@/lib/plan-execution/day-late';
import { joinWeek, lapsTogether, piecesSince, type Pieces } from '@/lib/plan-execution/pieces';
import { assessWeek, averageScore, type ActualActivity, type PlannedWorkout, type WorkoutAdherence } from '@/lib/academy/adherence';
import { extractWorkouts, plannedForWeek } from '@/lib/academy/report';
import { otherRows, secondWorkouts } from '@/lib/academy/same-day';
import { eachWorkout } from '@/lib/academy/both-workouts';
import { runnerWeekReader } from '@/lib/academy/pack-week';
import { loadPackMoves } from '@/lib/groups/pack-moves';
import { loadShownPacks } from '@/lib/academy/book-server';
import { plannedEndsMetres } from '@/lib/academy/planned-ends';
import { paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import { keptCopies, matchesOfKept } from '@/lib/academy/twins';
import { noClubWeekFor } from '@/lib/plans/club-week';
import { planOutsideFrom } from '@/lib/watch/monitor-only';
import { givenPlans } from '@/lib/plans/given-plan';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';
import { youthAthleteIds } from '@/lib/youth/world';
import { isMissingMatchesTable } from '@/lib/plans/match-athlete-activities';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { fetchWeeklyVolume } from '@/lib/athletes/weekly-volume';
import { coachWeeksFirst } from '@/lib/plans/scope-server';
import { filterQualifyingRuns } from '@/lib/prs/pr-buckets';
import { isRunType } from '@/lib/activities/sport';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { flattenPlannedSteps } from '@/lib/academy/segments';
import { gradePlanBlocks, traceFromLaps } from '@/lib/academy/execution';
import { dominantWatchStep, gradeWatchSteps } from '@/lib/academy/watch-steps';
import { resolveDominantPace } from '@/lib/plan-execution/dominant-pace';
import { stepLaps } from '@/lib/plan-execution/resolve';
import type { ExecutedWorkout } from '@/lib/garmin/executed-workout';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { Lane } from '@/lib/academy/group-lane';
import { effortOfDay } from '@/lib/coach/effort-today';
import { ROUTED_KINDS, alertsByEveryRole, rolesOffered, routingMatrix } from '@/lib/notifications/routing';
import {
  attentionRank, BAND_WEEKS, clubKmToDate, clubTotals, compareAttention, easyTooFast, isNewMember, isRepeatPain,
  backOn, missedStreak, normalizeAvailability, normalizeSetBy, painSpot, populationsOf, qualityTooSlow, sessionKind, dayOfTwo, stripCell,
  type Availability, type AvailabilitySetBy, type BandFlag, type ClubTotals, type GradedPaceSession, type StripState,
} from './attention';

type Db = ReturnType<typeof createServerClient>;

/** filterQualifyingRuns' rule (`kmWeek`, `kmWeekPlan`) on the graded shape: a run, with distance and time. */
export const isKmRun = (x: ActualActivity) => x.distance > 0 && x.duration > 0 && isRunType(x.activityType);

// ── Contract ─────────────────────────────────────────────────────────────────

export interface StripDay {
  dow: number;
  date: string;
  s: StripState;
  /** Km run that day (all runs), null when none. */
  km: number | null;
  /** Only with `startDay` Sunday (`weekKind=plan`): the runs in `km`, no rides (isKmRun); null when none. */
  runKm?: number | null;
  plannedKm: number;
  /** Both ends, only on a session the coach wrote as a range. */
  plannedKmMin?: number;
  plannedKmMax?: number;
  name: string | null;
}

export interface RosterRunner {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** 1..3, or null for no club pack (academy-only / ungrouped). */
  squad: number | null;
  pack: string | null;
  /** The raw group label when it is a "SUB h:mm" name. */
  sub: string | null;
  groupId: string | null;
  academy: boolean;
  isNew: boolean;
  joined: string | null;
  availability: Availability;
  availabilitySetBy: AvailabilitySetBy | null;
  /** A break with days that is on, or ahead (then `availability` is still 'active'). Its last day is inside it. */
  availabilityFrom?: string;
  availabilityUntil?: string | null;
  /** Out of the answer, with the pain, for staff who may not know it (lib/feedback/pain-view). */
  breakType?: BreakType;
  lists: string[];
  populations: string[];
  /** Plan week (Sun–Sat) km to date, and its targets. */
  planKm: number;
  toDateTarget: number;
  weekTarget: number;
  /** The low and high ends of the two targets: apart only when a session was written as a range. */
  toDateTargetMin?: number;
  toDateTargetMax?: number;
  weekTargetMin?: number;
  weekTargetMax?: number;
  /** Activity week (Monday) km — equals fetchWeeklyVolume for that week. */
  kmWeek: number;
  /** Only with `startDay` Sunday (`weekKind=plan`): Sunday to Saturday km, runs only, by kmWeek's own filter. `planKm` also counts rides. */
  kmWeekPlan?: number;
  strip: StripDay[];
  missedRun: number;
  lastRun: string | null;
  /** Only with `startDay` Sunday (`weekKind=plan`): the latest day with a run (isKmRun); `lastRun` counts any activity.
   *  null = no run in the days read, NOT "never": from the first graded plan week (BAND_WEEKS weeks, this one included;
   *  `weeksBack` on the runner page) up to today. The real last date of a runner gone longer is coach/quiet's. */
  lastRunDay?: string | null;
  offBand: BandFlag | null;
  slowBand: BandFlag | null;
  pain: { date: string; detail: string | null; where: string | null; rpe: number | null; repeat: boolean } | null;
  /** The caller may not see this runner's pain (lib/feedback/pain-view), so `pain: null` is not "no pain". */
  painHidden?: boolean;
  /** How hard today's run was, 1 to 10, as the runner answered after it (lib/coach/effort-today). null = no answer; absent = not read.
   *  Every reader of the roster gets it, for every pack (owner's yes, 31.12.2026): it is not pain, and `runnerWithoutPain` leaves it in. */
  effortToday?: number | null;
  weekExec: { done: number; of: number; pct: number | null };
  /** Per graded plan week, oldest first: assessWeek.avgScore as %, null before the runner joined or when their pack's paces are not known. */
  accuracy: Array<{ week: string; pct: number | null; done: number; of: number }>;
  plannedToday: boolean;
  ranToday: boolean;
  todayName: string | null;
  attention: number;
}

export interface RosterPayload {
  meta: {
    today: string;
    planWeek: string;
    activityWeek: string;
    nextPlanWeek: string;
    bandWeeks: string[];
    listsAvailable: boolean;
    availabilityAvailable: boolean;
  };
  squads: Array<{ squad: number; pack: string; sub: string | null; groupId: string }>;
  lists: Array<{ id: string; name: string; note: string | null; count: number }>;
  club: ClubTotals & { km: number; kmPrevSamePoint: number; runners: number; todaySession: string | null };
  nextWeekPublished: boolean;
  routing: Array<{ kind: string; label: string; roles: string[] | null }>;
  runners: RosterRunner[];
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const r1 = (m: number) => Math.round(m / 100) / 10;
const midKm = (p: PlannedWorkout) => (p.distanceMin + p.distanceMax) / 2000;
/** A day in one line: the names of both when it has two workouts. */
const namesOf = (ofDay: WorkoutAdherence[]): string | null =>
  (ofDay.length > 1 ? [...new Set(ofDay.map((w) => w.name).filter(Boolean))].join(' + ') || null : ofDay[0]?.name ?? null);

const ATHLETE_COLS = 'id, name, avatar_url, group_id, is_academy, created_at, approved_at, status, approved, role, groups!group_id(name)';

// Row shapes of the reads below. The Supabase client here is untyped, so these are what
// the select strings ask for, nothing more.
export interface AthleteRow {
  id: string;
  name: string | null;
  avatar_url: string | null;
  group_id: string | null;
  is_academy: boolean | null;
  created_at: string | null;
  approved_at?: string | null;
  status: string | null;
  approved: boolean | null;
  role: string | null;
  groups?: { name: string | null } | null;
  availability?: unknown;
  availability_set_by?: unknown;
  /** When the status last changed; null = never. */
  availability_since?: string | null;
  /** As it is stored: `break` is what it says of a break that is on or ahead. */
  academy_pause_reason?: unknown;
  break?: Break | null;
}
export interface AthleteListRow { id: string; name: string; note: string | null; created_at?: string | null }
interface PlanRow { id: string; athlete_id?: string | null; status?: string | null; week_start_date: string; parsed_workouts: unknown; created_at: string }
interface ActivityRow {
  id: string;
  athlete_id: string;
  start_time: string;
  distance: number;
  duration: number;
  moving_duration: number | null;
  average_pace: number | null;
  average_hr: number | null;
  activity_type: string | null;
  source: string | null;
}
interface FeedbackRow { athlete_id: string; pain: boolean | null; pain_detail: string | null; difficulty: number | null; created_at: string }
interface MatchRow { athlete_id: string; weekly_plan_id: string; workout_key: string; activity_id: string }
interface LapRow { id: string; laps: unknown; executed_workout?: unknown }

/**
 * The athletes, with availability as it is today (lib/athletes/away) when migration 186 is in; without it, everyone is active.
 * `availabilityError`: it is there and was not read, so "active" is not known of anybody. Whoever says something about a person by
 * it must not go on; a list that only leaves the mark out goes on as before.
 */
export async function readAthletes(db: Db, today = israelToday()): Promise<{ rows: AthleteRow[]; availability: boolean; availabilityError?: unknown }> {
  const read = (more: string) => db
    .from('athletes')
    .select(`${ATHLETE_COLS}, availability, availability_set_by, availability_since${more}`)
    .eq('coach_id', COACH_ID)
    .eq('status', 'active');
  let withAvail = await read(', academy_pause_reason');
  if (withAvail.error && isMissingColumn(withAvail.error)) withAvail = await read(''); // before 188: a break has no days
  if (!withAvail.error) {
    return { rows: ((withAvail.data || []) as unknown as AthleteRow[]).map((a) => settled(a, today)), availability: true };
  }
  const plain = await db.from('athletes').select(ATHLETE_COLS).eq('coach_id', COACH_ID).eq('status', 'active');
  if (plain.error) throw plain.error;
  return { rows: (plain.data || []) as unknown as AthleteRow[], availability: false, ...(isMissingColumn(withAvail.error) ? {} : { availabilityError: withAvail.error }) };
}

/** Lists and memberships; `null` when migration 186 isn't applied. */
export async function readLists(db: Db): Promise<{ lists: AthleteListRow[]; members: Array<{ list_id: string; athlete_id: string }> } | null> {
  const lists = await db.from('athlete_lists').select('id, name, note, created_at').order('created_at');
  if (lists.error) return null;
  const members = await db.from('athlete_list_members').select('list_id, athlete_id');
  if (members.error) return null;
  return { lists: (lists.data || []) as AthleteListRow[], members: (members.data || []) as Array<{ list_id: string; athlete_id: string }> };
}

/** Members who log in to the app (not a staff account with no training). */
export function isRosterMember(a: Pick<AthleteRow, 'approved'>): boolean {
  if (a.approved === false) return false;
  return true;
}

/**
 * Pace of a completed QUALITY session over its dominant block / watch step, or
 * `unknown` when no stretch could be located. Never the whole-run average: when
 * `resolveDominantPace` returns no `paceScope`, this answers unknown.
 */
export function blockPaceOf(
  raw: ParsedWorkout,
  w: WorkoutAdherence,
  row: { laps: unknown; executed_workout?: unknown } | undefined,
  lane: Lane,
  paceSec: number,
  pieces: Pieces | null = null,
): GradedPaceSession {
  const unknown: GradedPaceSession = { status: 'unknown', pace: null, bandMin: w.pace.plannedMin, bandMax: w.pace.plannedMax, date: w.date };
  if (!row) return unknown;
  const laps = normalizeStoredLaps(row.laps);
  const executed = (row.executed_workout as ExecutedWorkout | null) ?? null;
  const watched = executed ? gradeWatchSteps(executed, laps, lane, paceSec) : null;
  const trace = watched && dominantWatchStep(watched) ? null : traceFromLaps(lapsTogether(laps, pieces));
  const blocks = trace ? gradePlanBlocks(flattenPlannedSteps(raw), trace, paceSec) : null;
  const ranLaps = executed ? stepLaps({ laps: row.laps, executed_workout: executed }, laps) : laps;
  if (ranLaps !== laps) return unknown; // same rule as the feed: the steps run aren't the plan's
  const { pace, paceScope } = resolveDominantPace(w.pace, watched, blocks);
  if (!paceScope) return unknown;
  return { status: pace.status, pace: pace.actual, bandMin: pace.plannedMin, bandMax: pace.plannedMax, date: w.date };
}

// ── The loader ───────────────────────────────────────────────────────────────

/** Their average score as %, null when none of them has one. */
const scorePct = (sessions: Parameters<typeof averageScore>[0]): number | null => {
  const avg = averageScore(sessions);
  return avg == null ? null : Math.round(avg * 100);
};

export async function computeRoster(
  db: Db,
  opts: { week?: string | null; now?: Date; onlyAthleteId?: string | null; weeksBack?: number;
    /** SUNDAY_WEEK (`weekKind=plan`): the km week IS the plan week. Default: the Monday activity week. */
    startDay?: WeekStartDay } = {},
): Promise<RosterPayload> {
  const realToday = israelToday(opts.now);
  const currentPlanWeek = planWeekStartOf(realToday);
  const planWeek = opts.week ? planWeekStartOf(opts.week) : currentPlanWeek;
  const isCurrent = planWeek === currentPlanWeek;
  // A past week is closed: every day of it is judged.
  const today = isCurrent ? realToday : planWeek < currentPlanWeek ? addDaysToDateStr(planWeek, 6) : addDaysToDateStr(planWeek, -1);
  // The Monday week the coach is standing in — on a Sunday that is the week
  // closing tonight, not the Monday inside the new plan week.
  const startDay = opts.startDay ?? MONDAY_WEEK;
  const activityWeek = startDay === SUNDAY_WEEK ? planWeek : isCurrent ? getActivityWeekStart(israelDateAnchor(opts.now)) : activityWeekOfPlanWeek(planWeek);
  const bandWeeks = Array.from({ length: BAND_WEEKS }, (_, i) => shiftWeekStart(planWeek, i - (BAND_WEEKS - 1)));
  // The weeks graded: at least the rule window, more for the runner page's accuracy bars.
  const nGraded = Math.max(BAND_WEEKS, opts.weeksBack ?? BAND_WEEKS);
  const gradedWeeks = Array.from({ length: nGraded }, (_, i) => shiftWeekStart(planWeek, i - (nGraded - 1)));
  const nextPlanWeek = shiftWeekStart(planWeek, 1);
  const from = gradedWeeks[0] < addDaysToDateStr(activityWeek, -7) ? gradedWeeks[0] : addDaysToDateStr(activityWeek, -7);
  const to = addDaysToDateStr(planWeek, 7) > addDaysToDateStr(activityWeek, 6) ? addDaysToDateStr(planWeek, 6) : addDaysToDateStr(activityWeek, 6);

  const [{ rows: athleteRows, availability: availabilityAvailable }, groupsRes, sharedRes, settings, listsRes, routing, packs, since, lateSince] = await Promise.all([
    readAthletes(db, realToday),
    db.from('groups').select('id, name'),
    db
      .from('weekly_plans')
      .select('id, athlete_id, status, week_start_date, parsed_workouts, created_at')
      .eq('coach_id', COACH_ID)
      .in('week_start_date', [...gradedWeeks, nextPlanWeek])
      .is('athlete_id', null)
      .order('created_at', { ascending: false }),
    loadAcademySettings(),
    readLists(db),
    alertsByEveryRole(db).then(async (everyRole) => ({ offered: rolesOffered(everyRole), rows: await routingMatrix(db, undefined, everyRole).catch(() => null) })),
    loadShownPacks(db),
    piecesSince(db),
    dayLateSince(db),
  ]);
  // Which pack's plan somebody is judged by: not read is not "no pack".
  if (groupsRes.error) throw groupsRes.error;
  const tolerances = settings.tolerances;
  const athletes = athleteRows.filter(isRosterMember).filter((a) => !opts.onlyAthleteId || a.id === opts.onlyAthleteId);
  const ids = athletes.map((a) => a.id);
  // The pace band per member while `pace_band_setting` is on (lib/pace-band); the club's otherwise.
  const [tolerancesFor, moves, youth, outside] = await Promise.all([paceBandTolerancesFor(db, tolerances, ids), loadPackMoves(db, ids), youthAthleteIds(db), planOutsideFrom(db, ids)]);
  // Whose the club's week is goes by the pack of that week: with the moves unread there is no answer.
  if (moves.error) throw moves.error;
  // The club's week is not an academy-only trainee's or a youth's (lib/plans/club-week.ts): no own week, no plan.
  const noClub = noClubWeekFor(athletes, moves.rows, youth, { outside });
  const groupNames = new Map<string, string>(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));

  const sharedByWeek = new Map<string, PlanRow>();
  // A plan read that failed is not "no plan", and a failed own week must not be graded as the club's.
  if (sharedRes.error && !isMissingTable(sharedRes.error) && !isMissingColumn(sharedRes.error, 'athlete_id')) throw sharedRes.error;
  // A draft nobody was sent is not the club's week: not "published", and nobody is graded by it.
  for (const p of await givenPlans(db, (sharedRes.data || []) as PlanRow[])) if (!sharedByWeek.has(p.week_start_date)) sharedByWeek.set(p.week_start_date, p);

  const [indivRows, actRows, feedbackRows, volume] = ids.length ? await Promise.all([
    fetchAllRows<PlanRow>((a, b) => db
      .from('weekly_plans')
      .select('id, athlete_id, week_start_date, parsed_workouts, created_at, status')
      .in('athlete_id', ids)
      .in('week_start_date', gradedWeeks)
      .order('created_at', { ascending: false })
      .range(a, b)).catch((e): PlanRow[] => { if (!isMissingColumn(e, 'athlete_id')) throw e; return []; }),
    fetchAllRows<ActivityRow>((a, b) => db
      .from('athlete_activities')
      .select(('id, athlete_id, start_time, distance, duration, moving_duration, average_pace, average_hr, activity_type, source' + (since ? ', garmin_workout_id' : '')) as '*') // '*' for the types only: they cannot read a list that is put together
      .in('athlete_id', ids)
      .gte('start_time', `${from}T00:00:00Z`)
      .lte('start_time', `${lateSince ? addDaysToDateStr(to, 1) : to}T23:59:59Z`)
      .order('id')
      .range(a, b)),
    fetchAllRows<FeedbackRow>((a, b) => db
      .from('workout_feedback')
      .select('athlete_id, pain, pain_detail, difficulty, created_at')
      .in('athlete_id', ids)
      .gte('created_at', `${addDaysToDateStr(today, -35)}T00:00:00Z`)
      .order('created_at', { ascending: false })
      .range(a, b)).catch(() => []),
    fetchWeeklyVolume(db, { athleteIds: ids, weeks: 1, currentWeekStart: activityWeek, startDay }),
  ]) : [[] as PlanRow[], [] as ActivityRow[], [] as FeedbackRow[], { weeks: [activityWeek], byAthlete: new Map() }];

  const indivByKey = new Map<string, PlanRow>();
  // A week taken back, or a draft nobody was sent, is not theirs to miss: the club's week is, if they have one.
  // A trainee's race is a row beside the week their coach planned; for a club runner such a row is the week itself.
  for (const p of coachWeeksFirst(await givenPlans(db, indivRows))) {
    const key = `${p.athlete_id}|${p.week_start_date}`;
    if (!indivByKey.has(key)) indivByKey.set(key, p);
  }

  // Attribution from the matcher, for every plan in play.
  const planIds = [...new Set([...indivByKey.values(), ...sharedByWeek.values()].map((p) => p.id))];
  const attribution = new Map<string, Map<string, string[]>>(); // `${athlete}|${planId}` → key → ids
  if (planIds.length && ids.length) {
    const res = await fetchAllRows<MatchRow>((a, b) => db
      .from('activity_plan_matches')
      .select('athlete_id, weekly_plan_id, workout_key, activity_id')
      .in('athlete_id', ids)
      .in('weekly_plan_id', planIds)
      .range(a, b)).catch((e): MatchRow[] => { if (!isMissingMatchesTable(e)) throw e; return []; });
    for (const m of res) {
      const k = `${m.athlete_id}|${m.weekly_plan_id}`;
      const map = attribution.get(k) || new Map<string, string[]>();
      map.set(m.workout_key, [...(map.get(m.workout_key) || []), m.activity_id]);
      attribution.set(k, map);
    }
  }

  const copies = keptCopies(actRows);
  for (const [k, byKey] of attribution) attribution.set(k, matchesOfKept(byKey, copies));
  const runs = actRows.filter((r) => !copies.has(r.id));
  // Saturday's workout done on Sunday (plan-execution/day-late.ts), with the Sunday after the last week for its grade only.
  const late = await lateRuns(db, lateSince, actRows, copies);
  const lateAfter = new Map<string, ActualActivity[]>();
  const actsByAthlete = new Map<string, ActualActivity[]>();
  const rawRowById = new Map<string, ActivityRow>();
  const rowsOf = new Map<string, ActivityRow[]>();
  for (const r of runs) {
    rawRowById.set(r.id, r);
    if (since) rowsOf.set(r.athlete_id, [...(rowsOf.get(r.athlete_id) || []), r]);
    const after = !!lateSince && activityLocalDateStr(r.start_time) > to;
    if (after && !late.has(r.id)) continue;
    const list = (after ? lateAfter : actsByAthlete).get(r.athlete_id) || [];
    list.push({
      id: r.id,
      date: activityLocalDateStr(r.start_time),
      distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0,
      movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      averageHr: r.average_hr != null ? Number(r.average_hr) : null,
      activityType: r.activity_type ?? undefined,
    });
    (after ? lateAfter : actsByAthlete).set(r.athlete_id, list);
  }

  // Lists
  const listMembers = new Map<string, string[]>();
  for (const m of listsRes?.members || []) listMembers.set(m.athlete_id, [...(listMembers.get(m.athlete_id) || []), m.list_id]);

  // Pass 1: grade every athlete's three plan weeks; collect the quality sessions
  // whose block pace needs the laps.
  type Graded = { week: string; planId: string | null; planned: PlannedWorkout[]; raw: Map<string, ParsedWorkout>; adh: ReturnType<typeof assessWeek>; others: WorkoutAdherence[]; /** What `others` were written as. */ othersRaw: ReadonlyMap<WorkoutAdherence, ParsedWorkout>; noGrade: boolean; pieces: Map<string, Pieces> };
  const gradedByAthlete = new Map<string, Graded[]>();
  const qualityNeeds: Array<{ athleteId: string; raw: ParsedWorkout; w: WorkoutAdherence; lane: Lane; pieces: Pieces | null }> = [];
  // The club's week as the runner's watch had it, by the pack they were in that day.
  const clubWeek = runnerWeekReader(packs, moves);
  for (const a of athletes) {
    const joined = joinedOn(a);
    const laneOn = (date: string) => packs.versionOf(moves.groupOn(a, date));
    const acts = actsByAthlete.get(a.id) || [];
    const weeks: Graded[] = gradedWeeks.map((week) => {
      const own = indivByKey.get(`${a.id}|${week}`);
      // The club's week only where it is theirs; with none, no workouts.
      const plan = own ?? (noClub(a.id, week) ? undefined : sharedByWeek.get(week));
      const { workouts, noGrade } = own ? { workouts: extractWorkouts(own.parsed_workouts, laneOn(week)), noGrade: false } : clubWeek(plan?.parsed_workouts, a, week);
      const end = addDaysToDateStr(week, 6);
      const matched = plan ? attribution.get(`${a.id}|${plan.id}`) : undefined;
      // A workout recorded in pieces is one run here (plan-execution/pieces.ts).
      const { acts: inWeek, pieces } = joinWeek(late.size ? runsOfWeek([...acts, ...(lateAfter.get(a.id) || [])], week, late) : acts.filter((x) => x.date >= week && x.date <= end), { since, rows: rowsOf.get(a.id) || [], workouts, attribution: matched });
      const second = secondWorkouts(workouts, week, { own: !!own, runs: inWeek, stored: matched });
      const { planned: all, rawByDate } = plannedForWeek(workouts, week, { second });
      // A member's sessions before they joined are not theirs to miss.
      const planned = plannedSince(joined, end, all, acts);
      const read = assessWeek(planned, inWeek, tolerancesFor(a.id), second?.placed ?? matched);
      // The day's other workouts (academy/same-day.ts): in the counts, the score and the km, behind the day's own row.
      const others = otherRows(second, matched, read, inWeek, tolerancesFor(a.id)).filter((x) => !x.row.notJudged);
      // One that nobody can judge is in none of them, as the others.
      const adh = second?.unknown.size ? { ...read, workouts: read.workouts.filter((w) => !w.notJudged) } : read;
      return { week, planId: plan?.id ?? null, planned, raw: rawByDate, adh, others: others.map((x) => x.row), othersRaw: new Map(others.map((x) => [x.row, x.raw])), noGrade, pieces };
    });
    gradedByAthlete.set(a.id, weeks);
    for (const g of weeks.slice(-BAND_WEEKS)) {
      if (g.noGrade) continue;
      for (const w of eachWorkout(g.adh.workouts, g.others)) {
        const raw = g.othersRaw.get(w) ?? g.raw.get(w.date);
        if (!raw || !w.completed || !w.actual || w.planned.optional || w.date > today) continue;
        if (sessionKind(raw) === 'quality') qualityNeeds.push({ athleteId: a.id, raw, w, lane: laneOn(w.date), pieces: g.pieces.get(w.actual.id) ?? null });
      }
    }
  }

  // The laps and step lists, only for the quality sessions (the widest columns).
  const lapRows = new Map<string, LapRow>();
  const needIds = [...new Set(qualityNeeds.map((q) => q.w.actual!.id))];
  for (let i = 0; i < needIds.length; i += 200) {
    const chunk = needIds.slice(i, i + 200);
    const res = await db.from('athlete_activities').select('id, laps, executed_workout').in('id', chunk);
    const data = res.error
      ? (await db.from('athlete_activities').select('id, laps').in('id', chunk)).data
      : res.data;
    for (const r of (data || []) as LapRow[]) lapRows.set(r.id, r);
  }
  const blockByActivity = new Map<string, GradedPaceSession>();
  for (const q of qualityNeeds) {
    blockByActivity.set(q.w.actual!.id, blockPaceOf(q.raw, q.w, lapRows.get(q.w.actual!.id), q.lane, tolerancesFor(q.athleteId).paceSec, q.pieces));
  }

  // Feedback (pain) per athlete.
  const fbByAthlete = new Map<string, FeedbackRow[]>();
  for (const f of feedbackRows) fbByAthlete.set(f.athlete_id, [...(fbByAthlete.get(f.athlete_id) || []), f]);

  const efforts = await effortOfDay(db, today, runs.filter((x) => activityLocalDateStr(x.start_time) === today));

  const squadsSeen = new Map<number, { squad: number; pack: string; sub: string | null; groupId: string }>();
  let todaySession: string | null = null;

  const runners: RosterRunner[] = athletes.map((a) => {
    const allWeeks = gradedByAthlete.get(a.id)!;
    const weeks = allWeeks.slice(-BAND_WEEKS);
    const cur = weeks[weeks.length - 1];
    const acts = actsByAthlete.get(a.id) || [];
    const joined = joinedOn(a);
    const groupName = a.groups?.name ?? (a.group_id ? groupNames.get(a.group_id) : null) ?? null;
    const rg = groupName ? resolveGroup(groupName) : null;
    const squad = rg && rg.index >= 0 ? rg.index + 1 : null;
    const sub = groupName && /^SUB\b/i.test(groupName.trim()) ? groupName.trim() : null;
    if (squad && a.group_id && !squadsSeen.has(squad)) squadsSeen.set(squad, { squad, pack: memberPackName(groupName), sub, groupId: a.group_id });
    const availability = availabilityAvailable ? normalizeAvailability(a.availability) : 'active';
    const isNew = isNewMember(a.created_at, today);
    const listIds = listMembers.get(a.id) || [];

    const prescribed = [...cur.adh.workouts, ...cur.others].filter((w) => !w.planned.optional);
    const strip: StripDay[] = Array.from({ length: 7 }, (_, dow) => {
      const date = addDaysToDateStr(planWeek, dow);
      const ofDay = prescribed.filter((x) => x.date === date);
      const w = ofDay[0] ?? null;
      const planned = ofDay.map((x) => x.planned);
      const dayActs = acts.filter((x) => x.date === date && x.distance > 0);
      const km = dayActs.length ? r1(dayActs.reduce((t, x) => t + x.distance, 0)) : null;
      const dayRuns = dayActs.filter(isKmRun);
      return {
        dow, date,
        // With no grade a run is a run: "partial" would be one.
        s: dayOfTwo(ofDay.map((x) => stripCell({ date, today, planned: x, ran: dayActs.length > 0, joined })))
          ?? stripCell({ date, today, planned: w && cur.noGrade && w.completed ? { completed: true, score: 1 } : w, ran: dayActs.length > 0, joined }),
        km,
        ...(startDay === SUNDAY_WEEK ? { runKm: dayRuns.length ? r1(dayRuns.reduce((t, x) => t + x.distance, 0)) : null } : {}),
        // `km` is all of the day's, so the plan beside it is too.
        plannedKm: Math.round(planned.reduce((t, p) => t + midKm(p), 0) * 10) / 10,
        ...(planned.some((p) => p.distanceWritten) ? { plannedKmMin: r1(planned.reduce((t, p) => t + p.distanceMin, 0)), plannedKmMax: r1(planned.reduce((t, p) => t + p.distanceMax, 0)) } : {}),
        name: namesOf(ofDay),
      };
    });

    const toDate = prescribed.filter((w) => w.date < today || (w.date === today && w.completed));
    const weekExec = {
      done: toDate.filter((w) => w.completed).length,
      of: toDate.length,
      pct: cur.noGrade ? null : scorePct(toDate),
    };
    const allSessions = weeks.flatMap((g) => g.adh.workouts.map((w) => ({ date: w.date, completed: w.completed, optional: w.planned.optional })));
    // Back from an injury or a break: what they missed while they were out is not a streak. A past week that closed
    // before they came back is read as it was.
    const back = availabilityAvailable ? backOn(a) : null;
    const missedRun = missedStreak(allSessions, today, back && back <= today && back > (joined ?? '') ? back : joined);

    const easy: GradedPaceSession[] = [];
    const quality: GradedPaceSession[] = [];
    for (const g of weeks) if (!g.noGrade) for (const w of eachWorkout(g.adh.workouts, g.others)) {
      const raw = g.othersRaw.get(w) ?? g.raw.get(w.date);
      if (!raw || !w.completed || w.planned.optional || w.date > today) continue;
      const kind = sessionKind(raw);
      // An easy session's pace row is only a verdict when one band covers it (comparedMin set).
      if (kind === 'easy') easy.push({
        status: w.pace.comparedMin != null ? w.pace.status : 'unknown',
        pace: w.pace.actual, bandMin: w.pace.plannedMin, bandMax: w.pace.plannedMax, date: w.date,
      });
      if (kind === 'quality' && w.actual) quality.push(blockByActivity.get(w.actual.id) ?? { status: 'unknown', pace: null, bandMin: null, bandMax: null, date: w.date });
    }

    const fbs = fbByAthlete.get(a.id) || [];
    const pains = fbs.filter((f) => f.pain);
    const latestPain = pains[0] && String(pains[0].created_at).slice(0, 10) >= addDaysToDateStr(today, -14) ? pains[0] : null;
    const pain = latestPain ? {
      date: String(latestPain.created_at).slice(0, 10),
      detail: latestPain.pain_detail ?? null,
      where: painSpot(latestPain.pain_detail ?? null),
      rpe: latestPain.difficulty ?? null,
      repeat: isRepeatPain(pains.map((p) => ({ createdAt: p.created_at, detail: p.pain_detail ?? null }))),
    } : null;

    const todays = prescribed.filter((w) => w.date === today);
    const todayW = todays[0] ?? null;
    if (todayW && !todaySession && squad === 1) todaySession = todayW.name;
    const weekEnds = plannedEndsMetres(prescribed.map((w) => w.planned));
    const toDateEnds = plannedEndsMetres(prescribed.filter((w) => w.date <= today).map((w) => w.planned));
    const planActs = acts.filter((x) => x.date >= planWeek && x.date <= today);
    const row: RosterRunner = {
      id: a.id,
      name: a.name || '',
      avatarUrl: a.avatar_url || null,
      squad,
      pack: groupName ? memberPackName(groupName) : null,
      sub,
      groupId: a.group_id ?? null,
      academy: !!a.is_academy,
      isNew,
      joined,
      availability,
      availabilitySetBy: availabilityAvailable ? normalizeSetBy(a.availability_set_by) : null,
      ...breakFields(a.break),
      lists: listIds,
      populations: populationsOf({ squad, academy: !!a.is_academy, isNew, availability, listIds }),
      planKm: r1(planActs.filter((x) => x.distance > 0 && x.duration > 0).reduce((t, x) => t + x.distance, 0)),
      toDateTarget: Math.round(prescribed.filter((w) => w.date <= today).reduce((t, w) => t + midKm(w.planned), 0) * 10) / 10,
      toDateTargetMin: r1(toDateEnds.min),
      toDateTargetMax: r1(toDateEnds.max),
      weekTargetMin: r1(weekEnds.min),
      weekTargetMax: r1(weekEnds.max),
      weekTarget: Math.round(prescribed.reduce((t, w) => t + midKm(w.planned), 0) * 10) / 10,
      kmWeek: r1(volume.byAthlete.get(a.id)?.[0]?.meters ?? 0),
      ...(startDay === SUNDAY_WEEK ? { kmWeekPlan: r1(volume.byAthlete.get(a.id)?.[0]?.meters ?? 0) } : {}),
      strip,
      missedRun,
      lastRun: acts.map((x) => x.date).filter((d) => d <= today).sort().pop() ?? null,
      ...(startDay === SUNDAY_WEEK ? { lastRunDay: acts.filter((x) => x.date <= today && isKmRun(x)).map((x) => x.date).sort().pop() ?? null } : {}),
      offBand: easyTooFast(easy),
      slowBand: qualityTooSlow(quality),
      pain,
      ...(efforts ? { effortToday: efforts.get(a.id) ?? null } : {}),
      weekExec,
      accuracy: allWeeks.map((g) => {
        const closed = [...g.adh.workouts, ...g.others].filter((w) => !w.planned.optional && (w.date < today || (w.date === today && w.completed)));
        const before = !!joined && addDaysToDateStr(g.week, 6) < joined;
        return {
          week: g.week,
          pct: before || g.noGrade ? null : scorePct(closed),
          done: closed.filter((w) => w.completed).length,
          of: closed.length,
        };
      }),
      plannedToday: !!todayW,
      ranToday: todays.some((w) => w.completed),
      todayName: namesOf(todays),
      attention: 0,
    };
    return row;
  });
  for (const r of runners) {
    // Out runners carry no flags beyond their status: they're not expected to run.
    if (r.availability !== 'active') { r.offBand = null; r.slowBand = null; r.missedRun = 0; }
    r.attention = attentionRank(r);
  }
  runners.sort(compareAttention);

  const totals = clubTotals(runners.map((r) => ({
    availability: r.availability,
    weekDone: r.weekExec.done,
    weekOf: r.weekExec.of,
    weekScore: r.weekExec.pct == null ? null : r.weekExec.pct / 100,
    plannedToday: r.plannedToday,
    ranToday: r.ranToday,
    populations: r.populations,
  })));
  const clubKm = clubKmToDate(
    filterQualifyingRuns(runs).map((r) => ({ day: activityLocalDateStr(r.start_time), meters: Number(r.distance) || 0 })),
    activityWeek,
    today,
  );

  const lists = (listsRes?.lists || []).map((l) => ({
    id: l.id, name: l.name, note: l.note ?? null,
    count: (listsRes?.members || []).filter((m) => m.list_id === l.id && ids.includes(m.athlete_id)).length,
  }));

  return {
    meta: { today, planWeek, activityWeek, nextPlanWeek, bandWeeks, listsAvailable: !!listsRes, availabilityAvailable },
    squads: [...squadsSeen.values()].sort((x, y) => x.squad - y.squad),
    lists,
    club: { ...totals, ...clubKm, runners: runners.length, todaySession },
    nextWeekPublished: sharedByWeek.has(nextPlanWeek),
    routing: ROUTED_KINDS.map((k) => ({
      kind: k.kind,
      label: k.label,
      roles: routing.rows?.[k.kind] ? routing.offered.filter((r) => routing.rows?.[k.kind][r] === true) : null,
    })),
    runners,
  };
}

