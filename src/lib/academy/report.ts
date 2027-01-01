import { withoutPacedFor } from './paced-for';
import { errorCode } from '@/lib/errors/swallowed';
import { isRunRow } from '@/lib/activities/sport';
import { isRosterTrainee } from './roster-trainee';
import { keptCopies, matchesOfKept } from './twins';
import { plannedEndsMetres } from './planned-ends';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr, addDaysToDateStr, planWeekStartOf } from '@/lib/utils';
import { packOn, readPackHistory, type PackHistoryRow } from '@/lib/groups/pack-history';
import { packKeyReader, PacksNotRead } from '@/lib/plans/pack-key';
import { noClubWeekFor, type NoClubWeek } from '@/lib/plans/club-week';
import { planOutsideFrom, type PlanOutside } from '@/lib/watch/monitor-only';
import { youthAthleteIds, type YouthRead } from '@/lib/youth/world';
import { ParsedWorkout } from '@/lib/ai/types';
import {
  assessWeek,
  assessWorkout,
  buildPlannedWorkout,
  plannedMidpointMetres,
  ActualActivity,
  AdherenceTolerances,
  PlannedWorkout,
  WeekAdherence,
  WorkoutAdherence,
} from './adherence';
import { paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from './settings-server';
import { isMissingMatchesTable } from '@/lib/plans/match-athlete-activities';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isManualPlan } from '@/lib/plans/scope-server';
import { givenPlans, givenPlansOfMany, readerWeek, type GivenPlanRow } from '@/lib/plans/given-plan';
import { isMissingColumn, isMissingTable, isSchemaMissing } from '@/lib/supabase/schema-drift';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { runOfDay } from '@/lib/plans/run-of-day';
import { normalizeStoredLaps, type StoredLap } from '@/lib/garmin/laps';
import { effortReportFor, segmentReportFor, stepLaps } from '@/lib/plan-execution/resolve';
import { OLD_SCORE, scoredPace, scoreRules, scoreRun, type RulesOn } from '@/lib/plan-execution/score-rules';
import { oneTruthOf, type GradedRun } from '@/lib/plan-execution/one-truth';
import { pickPlanned } from '@/lib/plan-execution/ran-lane';
import { toExecutionSummary, type ExecutionSummary, type ExecutionVerdict } from '@/lib/plan-execution/verdict';
import type { EffortReport, Lap } from './segments';
import { dayLateSince, lateRuns, runsOfWeek } from '@/lib/plan-execution/day-late';
import { joinWeek, lapsTogether, piecesSince, type Pieces } from '@/lib/plan-execution/pieces';
import { workPaceOf } from './work-pace';
import { laneWorkouts, lanesDiffer, type Lane } from './group-lane';
import { loadThresholdSources } from './book-server';
import { isQualityWorkout } from '@/lib/plans/session-summary';
import { otherRows, secondWorkouts, weekOfAll, type AllWorkouts, type SecondWorkouts } from './same-day';

/** One planned workout, plus its accuracy verdict when the caller asked for one. */
export interface WorkoutAdherenceRow extends WorkoutAdherence {
  /**
   * The same accuracy verdict the athlete sees on the run itself — `null` when it
   * could not be graded (missed session, or a paced one whose laps nobody has
   * fetched yet). Absent entirely unless `withExecution` was set, so a caller can
   * never mistake "not asked for" for "not gradeable".
   */
  execution?: ExecutionSummary | null;
  /**
   * `score_one_truth`: something the score is made of could not be read this time. `execution` is null, and it is in no average and no
   * count of graded ones: not a zero, and not "it has none". The next read tries again. Only present when true.
   */
  scoreUnread?: true;
  /**
   * The pace of the WORK in a structured session — the mean over its graded
   * interval/active reps, with the band the first of them was written at. Null on
   * a session whose reps could not be read; absent unless `withExecution` was set.
   *
   * The trainee's week row needs it because the whole-run average of an interval
   * day is a number about the jog between the reps, and `pace.comparedMin` is
   * deliberately null there (see computeGradedPaceBand) — so without this the row
   * of the session that matters most would have no pace to judge at all.
   */
  workPace?: { actual: number; min: number; max: number } | null;
  /**
   * A quality session (intervals / tempo / fartlek / progressive — `isQualityWorkout`),
   * read off the raw planned workout. Absent unless `withQuality` was set.
   */
  quality?: boolean;
  /**
   * SERVER-ONLY. What the plan-vs-actual sheet is built from: the raw planned
   * workout, the stored laps and the full verdict (per-rep paces included). Set
   * only under `keepDetail`, and a route must never serialize it — raw laps are
   * the widest thing in this module, which is why the sheet route reduces them to
   * the chart's points first.
   */
  detail?: {
    workout: ParsedWorkout;
    laps: Lap[];
    /** Null for a session that has not been run, and for one whose score is not known this time (`scoreUnread`). */
    verdict: ExecutionVerdict | null;
    efforts: EffortReport | null;
  };
}

export interface AcademyWeek extends Omit<WeekAdherence, 'workouts'> {
  workouts: WorkoutAdherenceRow[];
  /**
   * Mean accuracy (0..1) over the workouts that could be graded, null when none
   * could. Deliberately NOT averaged over all planned workouts: a week whose laps
   * haven't been read yet would report a low club accuracy that means nothing,
   * which is why `gradedCount` travels with it.
   */
  avgAccuracy?: number | null;
  /** How many of `completedCount` carried a gradeable accuracy score. */
  gradedCount?: number;
  /**
   * The other workouts of the days that have more than one: `workouts` and the counts above keep one row a
   * date, which the phones key by. Absent when there are none. `all`: the week's counts with them.
   */
  sameDay?: WorkoutAdherenceRow[];
  all?: AllWorkouts;
}

export interface AthleteAdherence {
  athleteId: string;
  name: string;
  week: AcademyWeek;
  /**
   * Set only for a trainee whose week is the one their coach writes (no club group, or a youth)
   * when none is written: 0 planned is "no plan", not a week of rest and not 0% of one.
   */
  noPlan?: true;
  /** Only with `unread: 'mark'`: their week could not be read. The 0 planned is "not known": not "no plan" and not a week of rest. */
  notRead?: true;
  /** The workout `opts.other` named: beside the week, never one of its rows and in none of its counts. */
  other?: WorkoutAdherenceRow;
  /** Only with `opts.notByClub`: this week is the club's, and not one that was written for them. */
  byClub?: true;
}

export interface AcademyWeekReport {
  weekStart: string;
  weekEnd: string;
  athletes: AthleteAdherence[];
  /**
   * The tolerances this report was graded with, from academy settings. Returned so
   * a reader can say what "on target" meant here instead of restating the defaults
   * and being wrong the moment a coach edits them in AcademySettings.
   */
  tolerances: AdherenceTolerances;
}

// Sunday-based week start, matching how plans are saved (`planWeekStartOf`) and
// how the push route dates workouts (week_start_date + dayOfWeek, dayOfWeek 0=Sun).
//
// Thin wrappers over the shared helpers now: the no-argument form used to be
// `new Date()` plus `getUTCDay()`, which on Vercel's UTC clock resolves to the UTC
// calendar date — still yesterday between 00:00 and 03:00 in Israel. The cron that
// calls `addDaysStr(sundayOf(null), -7)` would then report the week before last.
export function sundayOf(dateStr?: string | null): string {
  return planWeekStartOf(dateStr);
}

export function addDaysStr(dateStr: string, days: number): string {
  return addDaysToDateStr(dateStr, days);
}

/**
 * A weekly_plans.parsed_workouts blob → the ParsedWorkout[] for ONE group.
 *
 * `groupNumber` matters: this used to always take the first group it found —
 * group1 — for every athlete. Distances happen to be identical across the three
 * groups in the plans published so far, but PACES are not: measured over the
 * published plans, 67% of group-2/3 work-pace bands differ from group 1's, by a
 * median of 10 s/km and up to 20 s/km. Against the ±5 s/km pace tolerance that
 * means a group-2 or group-3 athlete running exactly what their coach prescribed
 * was graded "slower than target" by construction.
 *
 * Falls back to any group present, then to any nested `workouts` array, so an
 * unusual blob still yields a plan rather than nothing.
 */
export { isRosterTrainee };

export function extractWorkouts(raw: any, groupNumber = 1): ParsedWorkout[] {
  if (!raw) return [];
  // Normalized so `workoutKey` is present even on plans published before the write
  // paths normalized — without it there is nothing to join activity_plan_matches on.
  const parsed = normalizeParsedWorkouts(raw) as any;
  if (Array.isArray(parsed.workouts)) return parsed.workouts;
  const preferred = parsed[`group${groupNumber}`]?.workouts;
  if (Array.isArray(preferred)) return preferred;
  for (const key of ['group1', 'group2', 'group3']) {
    if (parsed[key]?.workouts && Array.isArray(parsed[key].workouts)) return parsed[key].workouts;
  }
  for (const val of Object.values(parsed)) {
    if (val && typeof val === 'object' && Array.isArray((val as any).workouts)) return (val as any).workouts;
  }
  return [];
}

/**
 * Compute per-academy-athlete adherence for a week. Shared by the /api/academy/
 * adherence route and the weekly-report cron. Guarded against unmigrated columns.
 */
export async function computeAcademyWeekAdherence(opts: {
  weekStart?: string | null;
  onlyAthleteId?: string | null;
  /** Several athletes (a coach's own trainees). Applied with `onlyAthleteId` when both are set. */
  onlyAthleteIds?: string[] | null;
  /**
   * Also grade each completed workout for ACCURACY — the ring's percentage, not
   * the adherence score. Opt-in because it widens the activity read to include
   * `laps`, and raw Strava laps are stored verbatim: a club-week of them is on the
   * order of a megabyte, which the members overview has no use for.
   */
  withExecution?: boolean;
  /** Also attach `detail` (implies `withExecution`). One athlete's sheet only — see WorkoutAdherenceRow.detail. */
  keepDetail?: boolean;
  /** Also mark each row `quality` (no extra read: the raw plan is already loaded). */
  withQuality?: boolean;
  /**
   * A workout of a day that has more than one, by its key: the week keeps the first of each date, and this one is
   * answered beside it (`AthleteAdherence.other`). Absent when the day has no such workout, or when it is the day's row.
   */
  other?: { date: string; workoutKey: string };
  /**
   * For figures with no workout beside them (the weekly report): a day with strength before a run is graded by the run.
   * Without it, the day's first one, as every screen that shows the day's workout.
   */
  runFigures?: boolean;
  /** Only the workouts this says yes to are planned at all: asked before one is picked for each day (missed-streak.ts). */
  only?: (w: ParsedWorkout) => boolean;
  /** Also `sameDay` of the days that are only shown (same-day.ts). It is in no count, so whoever counts does not ask. */
  showSecond?: boolean;
  /**
   * Whose week the club's is not, beside those this report knows of itself (club-week-from.ts: S37 is off for scores). For a
   * reader that says somebody missed a workout (missed-streak-server.ts); it also gets `byClub`.
   */
  notByClub?: NoClubWeek;
  /**
   * For a list that can say "not known" about one trainee (`notRead`) and keep the others. Without it one week that could not be read
   * is an error for all: whoever sums or mails the numbers must not count it as 0. When no draft at all can be read it throws either way.
   */
  unread?: 'mark';
}): Promise<AcademyWeekReport> {
  if (opts.keepDetail) opts = { ...opts, withExecution: true };
  const weekStart = sundayOf(opts.weekStart);
  const weekEnd = addDaysStr(weekStart, 6);
  const supabase = createServerClient();

  // Every read below is small, and the cost of this function was almost entirely
  // the number of times it waited for a round trip rather than the size of any
  // one answer: seven queries in a row, ~350ms of latency each. They go in three
  // waves now — everything that needs nothing first, then everything that needs
  // only the roster, then the one thing that needs the plans. Same queries, same
  // results, three waits instead of seven.
  // The score switches first: they read nothing before their first day. Under `score_one_truth` a failed read of something the score is
  // made of is never another score: those runs have none this time (`scoreUnread`), and the week itself opens, read as without the switch.
  const rulesRead: Promise<RulesOn> = opts.withExecution ? scoreRules(supabase) : Promise.resolve(() => OLD_SCORE);
  let unread = false;
  const forScore = async <T,>(read: (o: { orThrow: boolean }) => Promise<T>): Promise<T> => {
    if ((await rulesRead)(weekEnd).oneTruth) {
      try { return await read({ orThrow: true }); } catch (err) { notRead(err); }
    }
    return read({ orThrow: false });
  };
  const notRead = (err: unknown) => { unread = true; console.error('Academy week: no scores this time:', errorCode(err)); };
  /** What needs only whose week it is. For one trainee asked for by id that is known from the start, so it goes with the first wave. */
  const readOf = (ids: string[]) => {
    const reads = [
      Promise.resolve(supabase
        .from('weekly_plans')
        .select('id, athlete_id, week_start_date, parsed_workouts, created_at, status')
        .eq('week_start_date', weekStart)
        .in('athlete_id', ids)
        .order('created_at', { ascending: false })),
      // The pack each trainee was in when this week started, not today's (migration 145).
      historyRead(supabase, ids),
      youthAthleteIds(supabase),
      forScore((o) => planOutsideFrom(supabase, ids, o)),
    ] as const;
    // An error is thrown where the answer is awaited; when nobody comes to it (not a trainee) it is nobody's.
    for (const read of reads) read.catch(() => {});
    return reads;
  };
  const early = opts.onlyAthleteId ? readOf([opts.onlyAthleteId]) : null;
  const [{ tolerances }, since, lateSince, rulesOn, athRes, packs, sharedRes] = await Promise.all([
    forScore(loadAcademySettings),
    forScore((o) => piecesSince(supabase, o)),
    dayLateSince(supabase),
    rulesRead,
    // 1) Academy athletes (or a single requested one).
    supabase
      .from('athletes')
      .select('id, name, is_academy, group_id, approved, status, academy_joined_on')
      .eq('coach_id', COACH_ID)
      .then((res) => (isMissingColumn(res.error, 'academy_joined_on')
        ? supabase.from('athletes').select('id, name, is_academy, group_id, approved, status').eq('coach_id', COACH_ID)
        : res))
      // `approved`/`status` are old columns, but a schema without them must not empty the
      // academy: the retry reads the roster as before.
      .then((res) => (res.error
        ? supabase.from('athletes').select('id, name, is_academy, group_id').eq('coach_id', COACH_ID)
        : res)),
    // Which of the plan's three group variants each athlete is actually graded
    // against: by the packs' goals, as the watch gets it. Read once rather than per athlete —
    // see extractWorkouts for why using the wrong group misgrades pace.
    packsRead(supabase),
    // The shared/group plan is the coach-wide one (athlete_id IS NULL) — must NOT
    // pick up another athlete's individual plan for the same week. Fall back to the
    // unscoped query ONLY if the athlete_id column isn't migrated (no personal rows
    // exist then): after a timeout the unscoped list holds trainees' own weeks, and
    // the newest of them would grade the whole academy.
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, created_at, status')
      .eq('coach_id', COACH_ID)
      .eq('week_start_date', weekStart)
      .is('athlete_id', null)
      .order('created_at', { ascending: false })
      .then((res) => (isMissingColumn(res.error, 'athlete_id')
        ? supabase
          .from('weekly_plans')
          .select('id, week_start_date, parsed_workouts, created_at, status')
          .eq('coach_id', COACH_ID)
          .eq('week_start_date', weekStart)
          .order('created_at', { ascending: false })
        : res)),
  ]);

  // A failed roster is not an empty academy.
  if (athRes.error) throw athRes.error;
  let athletes: any[] = (athRes.data || []).filter((a: any) => a.is_academy);
  // The academy's roster is its TRAINEES (launch N12): an applicant still waiting
  // (approved=false) or a row that left the club is not one, and counted them in the
  // weekly report, adherence, the queue, plans ("לבנות"), readiness and copy-week.
  // One trainee asked for by id (their own screens) is answered as before.
  if (!opts.onlyAthleteId) athletes = athletes.filter(isRosterTrainee);
  if (opts.onlyAthleteId) athletes = athletes.filter(a => a.id === opts.onlyAthleteId);
  if (opts.onlyAthleteIds) {
    const only = new Set(opts.onlyAthleteIds);
    athletes = athletes.filter(a => only.has(a.id));
  }

  if (!athletes.length) return { weekStart, weekEnd, athletes: [], tolerances };

  const athleteIds = athletes.map(a => a.id);
  // The pace band per trainee while `pace_band_setting` is on (lib/pace-band); the club's otherwise.
  // Starts now and is awaited at the grading, so it rides alongside the reads below.
  const tolerancesForRead = forScore((o) => paceBandTolerancesFor(supabase, tolerances, athleteIds, undefined, o));
  tolerancesForRead.catch(() => {});

  // 2) Planned workouts per athlete — individual plan wins, else shared group plan.
  // Ordered newest-first so `.find()` below picks the most recent plan per
  // athlete — weekly_plans has no uniqueness constraint on (athlete_id,
  // week_start_date), and a coach re-pushing a revised plan for the same
  // athlete/week always INSERTs a new row rather than updating the old one,
  // so more than one can exist for the same key. A race that staff wrote (a manual week) is a row of its own too, with
  // the club's days in it: nobody is graded by it.
  // Wave two: the individual plans and the week's activities. Both need only the
  // roster, so neither has any reason to wait for the other. `acts` is awaited
  // further down, where the actuals are folded in: whose plan is whose goes on meanwhile.
  // 3) Actual activities for the week. `laps` only when accuracy was asked for —
  // it is by far the widest column here and nothing else needs it. Paged: one answer
  // stops at 1,000 rows without a word, and whoever fell off reads as "did not run".
  const actsRead = fetchAllRows<any>((from, to) => supabase
    .from('athlete_activities')
    .select(
      'id, athlete_id, start_time, distance, duration, moving_duration, average_pace, activity_type, source'
      + (since ? ', garmin_workout_id' : '')
      + (opts.withExecution ? ', laps, average_hr' : '')
      // The watch's own steps, for the pace of the main part (score-rules.ts): only for a week the rule covers.
      + (rulesOn(addDaysStr(weekEnd, 1)).workOnly ? ', executed_workout' : ''),
    )
    .in('athlete_id', athleteIds)
    .gte('start_time', `${weekStart}T00:00:00Z`)
    .lte('start_time', `${lateSince ? addDaysStr(weekEnd, 1) : weekEnd}T23:59:59Z`)
    .order('id')
    .range(from, to));
  actsRead.catch(() => {});
  const [indiv, packHistory, youth, outside] = await Promise.all(early ?? readOf(athleteIds));
  // Whose week the club's is not: an academy trainee with no group that week, a youth, whoever's plan is outside the system.
  const known = noClubByHistory(athletes, packHistory, youth, outside);
  const noClub: NoClubWeek = (id, week) => known(id, week) || !!opts.notByClub?.(id, week);
  const groupNumberOf = (athlete: any): number =>
    packNumberOn(packs, { ...packHistory, rows: packHistory.rows.filter((r) => r.athlete_id === athlete.id) }, athlete.group_id, weekStart);
  /** The pack whose paces the watch's steps are read in. Packs not read: the first, for the steps' own paces are then kept. */
  const laneOf = (id: string): Lane => {
    try { return groupNumberOf(athletes.find((a) => a.id === id)) as Lane; } catch { return 1; }
  };
  const laneRead = (id: string): boolean => {
    try { groupNumberOf(athletes.find((a) => a.id === id)); return true; } catch { return false; }
  };
  // Unread personal weeks would grade everyone against the club's week, and unread runs would say
  // that nobody ran: both throw (the runs in fetchAllRows). Only a database without `athlete_id` really has no personal weeks.
  if (indiv.error && !isMissingTable(indiv.error) && !isMissingColumn(indiv.error, 'athlete_id')) throw indiv.error;
  // Only what the trainee was given (given-plan.ts): nobody missed a workout of a week that was taken back or never sent.
  // Whether it was, not read: an error, neither "missed" nor "no plan". A race beside such a week is no answer for it.
  const readGiven = async <T extends GivenPlanRow>(rows: T[]): Promise<{ given: T[]; notRead: Set<string> }> =>
    (opts.unread === 'mark' ? givenPlansOfMany(supabase, rows) : { given: await givenPlans(supabase, rows), notRead: new Set<string>() });
  const ownRead = await readGiven((indiv.error ? [] : (indiv.data || []) as any[]).filter(p => !isManualPlan(p)));
  const individualPlans = ownRead.given;
  const unreadWeek = new Set<string>(athletes.filter(a => ownRead.notRead.has(readerWeek(a.id, weekStart))).map(a => a.id));
  // Any other failure of the shared-plan read is the week's answer unknown, not "no plan".
  if (sharedRes.error && !isMissingTable(sharedRes.error)) throw sharedRes.error;
  // The club's week by the same rule, asked only when somebody here is graded by it.
  const byClub = athletes.filter(a => !unreadWeek.has(a.id) && !individualPlans.some(p => p.athlete_id === a.id) && !noClub(a.id, weekStart));
  const clubRead = byClub.length ? await readGiven(((sharedRes.data || []) as any[]).map(p => ({ ...p, athlete_id: null }))) : null;
  const sharedPlan = clubRead?.given[0];
  if (clubRead?.notRead.size) for (const a of byClub) unreadWeek.add(a.id);

  // The raw ParsedWorkout goes back alongside the PlannedWorkout it becomes.
  // `buildPlannedWorkout` reduces a session to its totals, which is all adherence
  // needs and not enough for accuracy: the per-rep verdicts are read off the
  // STEPS, so throwing the raw workout away here is what used to make a rep-level
  // score impossible anywhere but the athlete's own run page.

  // A list of trainees counts nobody's days before they joined the academy. One trainee's own board shows
  // those days and excuses them (week-board), so a read of one keeps them.
  const sinceJoining = (a: { academy_joined_on?: string | null }, workouts: ParsedWorkout[]) => {
    const joined = opts.onlyAthleteId ? '' : String(a.academy_joined_on ?? '').slice(0, 10);
    return joined > weekStart ? workouts.filter((w) => addDaysStr(weekStart, w.dayOfWeek) >= joined) : workouts;
  };

  const plannedByAthlete = new Map<string, PlannedWorkout[]>();
  const rawByAthlete = new Map<string, Map<string, ParsedWorkout>>();
  const workoutsOf = new Map<string, ParsedWorkout[]>();
  const noPlan = new Set<string>();
  const otherByAthlete = new Map<string, ParsedWorkout>();
  const ownWeek = new Set<string>();
  const secondByAthlete = new Map<string, SecondWorkouts | null>();
  const planIdByAthlete = new Map<string, string>();
  const weekByAthlete = new Map<string, unknown>();
  const ownPlanOf = (a: any) => individualPlans.find(p => p.athlete_id === a.id && !isManualPlan(p));
  const packPaces = await noTestIn(supabase, [sharedPlan?.parsed_workouts], athletes.filter((a) => !ownPlanOf(a) && !noClub(a.id, weekStart)).map((a) => a.id));
  for (const a of athletes) {
    const own = ownPlanOf(a);
    // With no club week of theirs, no own week is no plan.
    // Nor does the club's stand in for one that is there and could not be read.
    const plan = own || (unreadWeek.has(a.id) || noClub(a.id, weekStart) ? undefined : sharedPlan);
    if (!plan && !unreadWeek.has(a.id) && noClub(a.id, weekStart)) noPlan.add(a.id);
    if (plan?.id) planIdByAthlete.set(a.id, plan.id);
    weekByAthlete.set(a.id, plan?.parsed_workouts);
    const inPlan = sinceJoining(a, extractWorkouts(plan?.parsed_workouts, hasPackVersions(plan?.parsed_workouts) ? groupNumberOf(a) : undefined));
    const stored = opts.only ? inPlan.filter(opts.only) : inPlan;
    const theirs = plan && !own && packPaces.has(a.id) ? laneWorkouts({ workouts: stored }, groupNumberOf(a) as Lane) : stored;
    workoutsOf.set(a.id, theirs);
    if (own) ownWeek.add(a.id);
  }

  // Which activity was attributed to which workout — the SAME attribution the
  // matcher wrote and the coach can override, rather than this engine's own guess
  // by date. Absent (unmigrated table, or an athlete not yet re-synced) it simply
  // stays empty and assessWeek falls back to matching by day.
  const attributionByAthlete = new Map<string, Map<string, string[]>>();
  const shown = { startOf: new Map<string, number>(), sure: new Set<string>() };
  const planIds = Array.from(new Set(planIdByAthlete.values()));
  if (planIds.length) {
    type MatchRow = { athlete_id: string; weekly_plan_id: string; workout_key: string; activity_id: string; match_method?: string | null };
    const matches = await fetchAllRows<MatchRow>((from, to) => supabase
      .from('activity_plan_matches')
      .select('athlete_id, weekly_plan_id, workout_key, activity_id, match_method')
      .in('athlete_id', athleteIds)
      .in('weekly_plan_id', planIds)
      .order('id')
      .range(from, to)).catch((err): MatchRow[] => {
      if (isMissingMatchesTable(err)) return [];
      throw err;
    });
    for (const row of matches) {
      // Ignore a match against a plan this athlete isn't actually graded on.
      if (planIdByAthlete.get(row.athlete_id) !== row.weekly_plan_id) continue;
      if (row.match_method && row.match_method !== 'auto') shown.sure.add(row.activity_id);
      const forAthlete = attributionByAthlete.get(row.athlete_id) || new Map<string, string[]>();
      const ids = forAthlete.get(row.workout_key) || [];
      ids.push(row.activity_id);
      forAthlete.set(row.workout_key, ids);
      attributionByAthlete.set(row.athlete_id, forAthlete);
    }
  }

  const actualByAthlete = new Map<string, ActualActivity[]>();
  const lapsByActivity = new Map<string, Lap[]>();
  const rowById = new Map<string, Parameters<typeof stepLaps>[0]>();
  // A run recorded twice (Garmin + its Strava copy) is one run (twins.ts).
  const acts = await actsRead;
  const recorded = acts.filter(isRunRow);
  const copies = keptCopies(recorded);
  for (const [id, byKey] of attributionByAthlete) attributionByAthlete.set(id, matchesOfKept(byKey, copies));
  // Saturday's workout done on Sunday is of the week before (plan-execution/day-late.ts).
  const late = await lateRuns(supabase, lateSince, recorded, copies);
  const ofWeek = lateSince ? new Set(runsOfWeek(recorded.map((r) => ({ id: r.id as string, date: activityLocalDateStr(r.start_time) })), weekStart, late).map((r) => r.id)) : null;
  const runRows = recorded.filter((r) => !copies.has(r.id) && (!ofWeek || ofWeek.has(r.id)));
  for (const r of runRows) {
    rowById.set(r.id, r);
    if (opts.withExecution) lapsByActivity.set(r.id, normalizeStoredLaps(r.laps));
    shown.startOf.set(r.id, Date.parse(r.start_time));
    const arr = actualByAthlete.get(r.athlete_id) || [];
    arr.push({
      id: r.id,
      date: activityLocalDateStr(r.start_time),
      distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0,
      movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      ...(opts.withExecution ? { averageHr: r.average_hr != null ? Number(r.average_hr) : null } : {}),
      activityType: r.activity_type,
    });
    actualByAthlete.set(r.athlete_id, arr);
  }

  // A workout recorded in pieces is one run here (plan-execution/pieces.ts), by the main part's id.
  const piecesByRun = new Map<string, Pieces>();
  const joinedOf = new Map<string, ActualActivity[]>();
  // The rows wait for the matches and the runs: on a day with two workouts they say which one is its row.
  for (const a of athletes) {
    const theirs = workoutsOf.get(a.id) || [];
    const joined = joinWeek(actualByAthlete.get(a.id) || [], {
      since, rows: since ? runRows.filter(r => r.athlete_id === a.id) : [], workouts: theirs, attribution: attributionByAthlete.get(a.id),
    });
    for (const [id, p] of joined.pieces) piecesByRun.set(id, p);
    joinedOf.set(a.id, joined.acts);
    const second = secondWorkouts(theirs, weekStart, { own: ownWeek.has(a.id), runs: joined.acts, stored: attributionByAthlete.get(a.id), ...(opts.showSecond ? { shown } : {}) });
    secondByAthlete.set(a.id, second);
    const { planned, rawByDate } = plannedForWeek(theirs, weekStart, { runFigures: opts.runFigures, second });
    plannedByAthlete.set(a.id, planned);
    rawByAthlete.set(a.id, rawByDate);
    const { other } = opts;
    const named = other && theirs.find((w) => w.workoutKey === other.workoutKey && addDaysStr(weekStart, w.dayOfWeek) === other.date);
    if (named && rawByDate.get(other.date) !== named) otherByAthlete.set(a.id, named);
  }

  // `score_one_truth`: one run, one score (plan-execution/one-truth.ts).
  const oneTruth = opts.withExecution
    ? await oneTruthOf(supabase, runRows, rulesOn, { readOnly: true, copies }).catch((err) => { notRead(err); return new Map<string, GradedRun>(); })
    : new Map<string, GradedRun>();
  /**
   * The feed's grade of a run, for its row here. Not where the row is by the pack the week began in and the runner moved since, and not on
   * a day with more than one workout (plans/second-workout-from.ts): which of them a row is for is decided there.
   */
  const gradeOf = (id: string, athleteId: string, raw: ParsedWorkout): GradedRun | null => {
    const run = oneTruth.get(id);
    if (!run || run.planned.dayOfWeek !== raw.dayOfWeek || (run.laneSource === 'assigned' && run.lane !== laneOf(athleteId))) return null;
    return (workoutsOf.get(athleteId) || []).filter((w) => w.dayOfWeek === raw.dayOfWeek).length > 1 ? null : run;
  };

  // 4) Assess each athlete.
  const tolerancesFor = await tolerancesForRead;
  const result: AthleteAdherence[] = athletes.map(a => {
    const runs = joinedOf.get(a.id) || [];
    const week = assessWeek(
      plannedByAthlete.get(a.id) || [],
      runs,
      tolerancesFor(a.id),
      secondByAthlete.get(a.id)?.placed ?? attributionByAthlete.get(a.id),
    );
    const extra = otherRows(secondByAthlete.get(a.id) ?? null, attributionByAthlete.get(a.id), week, runs, tolerancesFor(a.id));
    const sameDay: WorkoutAdherenceRow[] = extra.map(({ raw, row }) => ({
      ...(opts.withExecution ? withAccuracy({ ...week, workouts: [row] }, a.id, raw).workouts[0] : row),
      ...(opts.withQuality ? { quality: isQualityWorkout(raw) } : {}),
    }));
    const counted = extra.filter((e) => !e.onlyShown);
    const graded: AcademyWeek = {
      ...(opts.withExecution ? withAccuracy(week, a.id) : week),
      ...(extra.length ? { sameDay } : {}),
      ...(counted.length ? { all: weekOfAll([...week.workouts, ...counted.map((e) => e.row)]) } : {}),
    };
    const none = {
      ...(noPlan.has(a.id) ? { noPlan: true as const } : {}),
      ...(unreadWeek.has(a.id) ? { notRead: true as const } : {}),
      ...(opts.notByClub && planIdByAthlete.has(a.id) && !ownWeek.has(a.id) ? { byClub: true as const } : {}),
      ...otherOf(a.id, week),
    };
    if (!opts.withQuality) return { athleteId: a.id, name: a.name, week: graded, ...none };
    const rawByDate = rawByAthlete.get(a.id);
    return {
      athleteId: a.id,
      name: a.name,
      ...none,
      week: {
        ...graded,
        workouts: graded.workouts.map((w) => {
          const raw = rawByDate?.get(w.date);
          return { ...w, quality: raw ? isQualityWorkout(raw) : false };
        }),
      },
    };
  });

  /** The named workout, graded by the run that was matched to it and by no other: the day's other run is not its run. */
  function otherOf(athleteId: string, week: WeekAdherence): { other?: WorkoutAdherenceRow } {
    const raw = otherByAthlete.get(athleteId);
    if (!raw || !opts.other) return {};
    const id = raw.workoutKey ? attributionByAthlete.get(athleteId)?.get(raw.workoutKey)?.[0] : undefined;
    const run = (id && actualByAthlete.get(athleteId)?.find((r) => r.id === id)) || null;
    const row = assessWorkout(buildPlannedWorkout(raw, opts.other.date), run, tolerancesFor(athleteId));
    return { other: opts.withExecution ? withAccuracy({ ...week, workouts: [row] }, athleteId, raw).workouts[0] : row };
  }

  /**
   * Fold the accuracy verdict into a week that has already been assessed.
   *
   * Built on the adherence row `assessWeek` just produced rather than re-deriving
   * one, so the coach's percentage and the metric rows printed beside it in the
   * compliance table describe the same run — including which activity the week
   * decided a session was run FOR, which its own attribution (or same-day
   * fallback) settled and a second pass could settle differently.
   */
  function withAccuracy(week: WeekAdherence, athleteId: string, only?: ParsedWorkout): AcademyWeek {
    const tolerances = tolerancesFor(athleteId);
    const rawByDate = rawByAthlete.get(athleteId);
    const workouts: WorkoutAdherenceRow[] = week.workouts.map((w) => {
      const raw = only ?? rawByDate?.get(w.date);
      if (!w.completed || !w.actual || !raw) {
        // A session not run yet still has its steps, and the trainee's home draws
        // today's from them — so under `keepDetail` the plan travels even without a run.
        return {
          ...w,
          execution: null,
          workPace: null,
          ...(opts.keepDetail && raw ? { detail: { workout: withoutPacedFor(raw), laps: [], verdict: null, efforts: null } } : {}),
        };
      }
      if (rulesOn(w.actual.date).oneTruth && (unread || !laneRead(athleteId))) {
        return {
          ...w,
          execution: null,
          scoreUnread: true as const,
          workPace: null,
          ...(opts.keepDetail ? { detail: { workout: withoutPacedFor(raw), laps: lapsByActivity.get(w.actual.id) || [], verdict: null, efforts: null } } : {}),
        };
      }
      const one = gradeOf(w.actual.id, athleteId, raw);
      if (one) {
        return {
          ...w,
          execution: toExecutionSummary(one.verdict),
          workPace: workPaceOf(one.verdict, one.efforts),
          ...(opts.keepDetail ? { detail: { workout: withoutPacedFor(raw), laps: one.laps, verdict: one.verdict, efforts: one.efforts } } : {}),
        };
      }
      const own = lapsByActivity.get(w.actual.id) || [], row = rowById.get(w.actual.id), pieces = piecesByRun.get(w.actual.id);
      const rules = rulesOn(w.actual.date);
      const ranLaps = rules.workOnly && row ? stepLaps(row, own) : own;
      const laps = lapsTogether(ranLaps, pieces);
      const efforts = effortReportFor(raw, laps, tolerances.paceSec, rules.workOnly);
      const { pace, scope, ...parts } = scoredPace({
        pace: w.pace, planned: raw, laps: own as StoredLap[], ranLaps, executed: row?.executed_workout, lane: laneOf(athleteId),
        plannedFor: (l) => pickPlanned(laneWorkouts(weekByAthlete.get(athleteId), l), raw.dayOfWeek, raw.workoutKey), pieces, paceSec: tolerances.paceSec, rules,
      });
      // Laps are read, never fetched. Grading a club-week would otherwise mean one
      // Garmin round trip per session — and a paced session whose laps are missing
      // comes back `ungraded` rather than scored on distance alone, so the gap
      // shows up as an honest "—" instead of a confident wrong number.
      const verdict = scoreRun({
        activityId: w.actual.id,
        athleteId,
        adherence: { ...w, pace },
        segments: segmentReportFor(raw, laps, tolerances.paceSec, rules.workOnly),
        // The same rep search this table renders below the score. It has to be in
        // the score too, or the coach reads "partially done, 15 of 19 reps at
        // target" next to a 97%.
        efforts,
        tolerances,
        workoutName: w.name,
        ...scope,
      }, { planned: raw, rules, laps, ...parts });
      return {
        ...w,
        execution: toExecutionSummary(verdict),
        workPace: workPaceOf(verdict, efforts),
        ...(opts.keepDetail ? { detail: { workout: withoutPacedFor(raw), laps, verdict, efforts } } : {}),
      };
    });

    const scores = workouts
      .map((w) => w.execution?.score)
      .filter((score): score is number => score != null);
    return {
      ...week,
      workouts,
      avgAccuracy: scores.length ? scores.reduce((sum, s) => sum + s, 0) / scores.length / 100 : null,
      gradedCount: scores.length,
    };
  }

  // One trainee's report says what "on target" meant for THEM (their band, with the flag on).
  return { weekStart, weekEnd, athletes: result, tolerances: opts.onlyAthleteId ? tolerancesFor(opts.onlyAthleteId) : tolerances };
}

/** Is this week written in a version for each pack? One written once for everybody, and a trainee's own, need no pack. */
const hasPackVersions = (parsed: unknown) => !!parsed && !Array.isArray((parsed as { workouts?: unknown }).workouts);

type Db = ReturnType<typeof createServerClient>;

/**
 * Who of these is shown and graded by their pack's own paces in a club week kept as one list: whoever has no test, as
 * plan-basis.ts `forNoTest` reads it and as the watch has it. With a test the list's paces (pack 1's) are restated to
 * it. Asked only where such a week is somebody's; the tests not read, it throws: pack 1's paces may be another pack's.
 */
async function noTestIn(supabase: Db, clubWeeks: unknown[], ids: string[]): Promise<ReadonlySet<string>> {
  if (!ids.length || !clubWeeks.some((club) => !hasPackVersions(club) && lanesDiffer(club))) return new Set();
  const tests = await loadThresholdSources(supabase, ids, { orThrow: true });
  return new Set(ids.filter((id) => !tests[id]));
}
type PacksRead = { key: Awaited<ReturnType<typeof packKeyReader>> | null; error: unknown };
type HistoryRead = { rows: PackHistoryRow[]; error: unknown };
/** The packs and the history, or why they were not read: it matters only to a week with a version for each pack, and to whose the club's week is. */
const packsRead = (supabase: Db): Promise<PacksRead> =>
  packKeyReader(supabase).then((key) => ({ key, error: null }), (error: unknown) => ({ key: null, error }));
const historyRead = (supabase: Db, ids: string[]): Promise<HistoryRead> =>
  readPackHistory(supabase, ids, { orThrow: true }).then((rows) => ({ rows, error: null }), (error: unknown) => ({ rows: [], error }));
function historyOrThrow(history: HistoryRead): PackHistoryRow[] {
  if (history.error && !isSchemaMissing(history.error)) throw new PacksNotRead(history.error);
  return history.rows;
}
/** `noClubWeekFor`, asked only where a trainee has no week of their own: unread, neither the club's week nor "no plan" is an answer. */
function noClubByHistory(athletes: Array<{ id: string; is_academy?: boolean | null; group_id?: string | null }>, history: HistoryRead, youth: YouthRead, outside: PlanOutside): NoClubWeek {
  const answer = noClubWeekFor(athletes, history.rows, youth, { outside });
  const academy = new Set(athletes.filter((a) => a.is_academy).map((a) => a.id));
  return (athleteId, weekStart) => {
    if (academy.has(athleteId)) historyOrThrow(history);
    return answer(athleteId, weekStart);
  };
}

/**
 * Which of the plan's three versions a trainee is graded by, 1-3: by the packs' goals, as the watch gets it.
 * Not read, it throws: grading by the middle one would be by another pack's paces.
 */
function packNumberOn(packs: PacksRead, history: HistoryRead, groupId: string | null | undefined, weekStart: string): number {
  if (!packs.key) throw new PacksNotRead(packs.error);
  historyOrThrow(history);
  return Number(packs.key(packOn(history.rows, groupId ?? null, weekStart)).slice(-1));
}

/**
 * One week's ParsedWorkout[] → the PlannedWorkout[] adherence grades, plus the raw
 * workout per date.
 *
 * The raw ParsedWorkout goes back alongside the PlannedWorkout it becomes.
 * `buildPlannedWorkout` reduces a session to its totals, which is all adherence
 * needs and not enough for accuracy: the per-rep verdicts are read off the STEPS,
 * so throwing the raw workout away here is what used to make a rep-level score
 * impossible anywhere but the athlete's own run page.
 *
 * One workout a day, its first; `second` (same-day.ts): the day's row where it is not the first. A day it tells
 * apart has every workout beside the row, so `runFigures` picks no other row there.
 */
export function plannedForWeek(workouts: ParsedWorkout[], weekStart: string, opts: { runFigures?: boolean; second?: (Pick<SecondWorkouts, 'rowOf' | 'days'> & Partial<Pick<SecondWorkouts, 'unknown'>>) | null } = {}): {
  planned: PlannedWorkout[];
  rawByDate: Map<string, ParsedWorkout>;
} {
  const seen = new Set<number>();
  const planned: PlannedWorkout[] = [];
  const rawByDate = new Map<string, ParsedWorkout>();
  for (const first of workouts) {
    if (seen.has(first.dayOfWeek)) continue;
    seen.add(first.dayOfWeek);
    const apart = opts.second?.days.has(addDaysStr(weekStart, first.dayOfWeek));
    const w = opts.second?.rowOf.get(first.dayOfWeek)
      ?? (opts.runFigures && !apart ? runOfDay(first, workouts.filter((x) => x.dayOfWeek === first.dayOfWeek)) : first);
    // The same key WorkoutAdherence.date carries (it is planned.date verbatim).
    const date = addDaysStr(weekStart, w.dayOfWeek);
    planned.push(opts.second?.unknown?.has(date) ? { ...buildPlannedWorkout(w, date), runUnknown: true } : buildPlannedWorkout(w, date));
    rawByDate.set(date, w);
  }
  return { planned, rawByDate };
}

/** One plan week of one athlete, reduced to the four numbers the trainee's journey reads. */
export interface AthleteWeekHistory {
  weekStart: string;
  plannedCount: number;
  completedCount: number;
  /** Mid-point of the planned distance range over the week's workouts, metres. */
  plannedM: number;
  /** Its low and high ends (planned-ends.ts), metres. */
  plannedMinM?: number;
  plannedMaxM?: number;
  /** Every activity in the plan week (Sun–Sat), metres. */
  ranM: number;
  /** The same over every workout, when a day of the week has two. The ones above keep one a date. */
  all?: { plannedCount: number; completedCount: number; plannedM: number };
}

/**
 * Many weeks of ONE athlete's adherence, for the trainee home's km chart and its
 * journey tiles ("% of plan done", "weeks in a row ≥80%").
 *
 * Not `computeAcademyWeekAdherence` in a loop: that is three waves of queries per
 * week, so a season of tiles would be ~150 round trips. This reads each table
 * ONCE for the whole range — the plans, the activities, the matcher's attribution
 * — and grades each week in memory with the same `assessWeek`, the same group
 * variant and the same individual-over-shared plan precedence, so a week here
 * counts exactly what the compliance table counts for it.
 *
 * No laps: nothing here needs accuracy, only completed-or-not.
 */
export async function computeAthleteWeekHistory(opts: {
  athleteId: string;
  /** Plan week starts (Sundays), inclusive. */
  fromWeek: string;
  toWeek: string;
}): Promise<AthleteWeekHistory[]> {
  const fromWeek = sundayOf(opts.fromWeek);
  const toWeek = sundayOf(opts.toWeek);
  if (fromWeek > toWeek) return [];
  const weeks: string[] = [];
  for (let w = fromWeek; w <= toWeek; w = addDaysStr(w, 7)) weeks.push(w);
  const lastDay = addDaysStr(toWeek, 6);

  const supabase = createServerClient();
  const lateSince = await dayLateSince(supabase);
  const [{ tolerances }, athRes, packs, packHistory, youth, outside, sharedRes, indivRes, actsRes] = await Promise.all([
    loadAcademySettings(),
    supabase.from('athletes').select('id, is_academy, group_id').eq('id', opts.athleteId).maybeSingle(),
    packsRead(supabase),
    historyRead(supabase, [opts.athleteId]),
    youthAthleteIds(supabase),
    planOutsideFrom(supabase, [opts.athleteId]),
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, created_at, status')
      .eq('coach_id', COACH_ID)
      .is('athlete_id', null)
      .gte('week_start_date', fromWeek)
      .lte('week_start_date', toWeek)
      .order('created_at', { ascending: false }),
    supabase
      .from('weekly_plans')
      .select('id, week_start_date, parsed_workouts, created_at, status')
      .eq('athlete_id', opts.athleteId)
      .gte('week_start_date', fromWeek)
      .lte('week_start_date', toWeek)
      .order('created_at', { ascending: false }),
    supabase
      .from('athlete_activities')
      .select('id, start_time, distance, duration, moving_duration, average_pace, activity_type, source')
      .eq('athlete_id', opts.athleteId)
      .gte('start_time', `${fromWeek}T00:00:00Z`)
      .lte('start_time', `${lateSince ? addDaysStr(lastDay, 1) : lastDay}T23:59:59Z`),
  ]);

  // Each week graded against the pack at its start (migration 145).
  const groupNumberOn = (weekStart: string) => {
    if (athRes.error && !isSchemaMissing(athRes.error)) throw new PacksNotRead(athRes.error);
    return packNumberOn(packs, packHistory, (athRes.data as any)?.group_id, weekStart);
  };

  // As the single-week report: an unread plan or run is not "no plan" and not "did not run".
  for (const { error } of [sharedRes, indivRes]) if (error && !isMissingTable(error) && !isMissingColumn(error, 'athlete_id')) throw error;
  if (actsRes.error) throw actsRes.error;
  // Whose week the club's is needs the athlete.
  if (athRes.error && !isMissingColumn(athRes.error)) throw new PacksNotRead(athRes.error);
  const who = athRes.data as { id: string; is_academy?: boolean | null; group_id?: string | null } | null;
  const noClub = noClubByHistory(who ? [who] : [], packHistory, youth, outside);

  // Newest-first per week, individual over shared — the same precedence as the
  // single-week report (a re-pushed plan INSERTs a new row).
  const planOf = new Map<string, any>();
  // A race beside a week is no answer for it, as in the single-week report.
  const mine = ((indivRes.error ? [] : indivRes.data || []) as any[]).filter(p => !isManualPlan(p)).map(p => ({ ...p, athlete_id: opts.athleteId }));
  const ownWeeks = new Set<string>();
  for (const p of await givenPlans(supabase, mine)) {
    if (planOf.has(p.week_start_date)) continue;
    planOf.set(p.week_start_date, p);
    ownWeeks.add(p.week_start_date);
  }
  const clubs = ((sharedRes.error ? [] : sharedRes.data || []) as any[]).filter(p => !planOf.has(p.week_start_date) && !noClub(opts.athleteId, String(p.week_start_date).slice(0, 10))).map(p => ({ ...p, athlete_id: null }));
  for (const p of await givenPlans(supabase, clubs)) {
    if (!planOf.has(p.week_start_date)) planOf.set(p.week_start_date, p);
  }

  const attribution = new Map<string, Map<string, string[]>>();
  const planIds = [...new Set([...planOf.values()].map((p) => p.id).filter(Boolean))];
  if (planIds.length) {
    const matchRes = await supabase
      .from('activity_plan_matches')
      .select('weekly_plan_id, workout_key, activity_id')
      .eq('athlete_id', opts.athleteId)
      .in('weekly_plan_id', planIds);
    if (matchRes.error && !isMissingMatchesTable(matchRes.error)) throw matchRes.error;
    for (const row of (matchRes.data || []) as any[]) {
      const forPlan = attribution.get(row.weekly_plan_id) || new Map<string, string[]>();
      const ids = forPlan.get(row.workout_key) || [];
      ids.push(row.activity_id);
      forPlan.set(row.workout_key, ids);
      attribution.set(row.weekly_plan_id, forPlan);
    }
  }

  const actsByWeek = new Map<string, ActualActivity[]>();
  const allActs: ActualActivity[] = [];
  const recorded = ((actsRes.data || []) as any[]).filter(isRunRow);
  const copies = keptCopies(recorded);
  for (const [id, byKey] of attribution) attribution.set(id, matchesOfKept(byKey, copies));
  for (const r of recorded) {
    if (!r.start_time || copies.has(r.id)) continue;
    const date = activityLocalDateStr(r.start_time);
    const week = sundayOf(date);
    const arr = actsByWeek.get(week) || [];
    arr.push({
      id: r.id,
      date,
      distance: Number(r.distance) || 0,
      duration: Number(r.duration) || 0,
      movingDuration: r.moving_duration != null ? Number(r.moving_duration) : null,
      averagePace: r.average_pace != null ? Number(r.average_pace) : null,
      activityType: r.activity_type,
    });
    actsByWeek.set(week, arr);
    allActs.push(arr[arr.length - 1]);
  }
  const late = await lateRuns(supabase, lateSince, recorded.filter((r) => r.start_time), copies);

  // The club's weeks that are theirs, read as the single-week report reads them.
  const clubWeeks = weeks.filter((w) => planOf.has(w) && !ownWeeks.has(w));
  const packPaces = (await noTestIn(supabase, clubWeeks.map((w) => planOf.get(w).parsed_workouts), [opts.athleteId])).has(opts.athleteId);

  return weeks.map((weekStart) => {
    const plan = planOf.get(weekStart);
    const stored = extractWorkouts(plan?.parsed_workouts, hasPackVersions(plan?.parsed_workouts) ? groupNumberOn(weekStart) : undefined);
    const own = ownWeeks.has(weekStart);
    const theirs = packPaces && !own && !hasPackVersions(plan?.parsed_workouts) && lanesDiffer({ workouts: stored }) ? laneWorkouts({ workouts: stored }, groupNumberOn(weekStart) as Lane) : stored;
    const acts = actsByWeek.get(weekStart) || [];
    const graded = late.size ? runsOfWeek(allActs, weekStart, late) : acts;
    const matched = plan?.id ? attribution.get(plan.id) : undefined;
    const second = secondWorkouts(theirs, weekStart, { own, runs: graded, stored: matched });
    const { planned } = plannedForWeek(theirs, weekStart, { second });
    const known = planned.filter((p) => !p.runUnknown);
    const ends = plannedEndsMetres(known);
    // The km stay in the week they were run; only the workout is Saturday's.
    const week = assessWeek(planned, graded, tolerances, second?.placed ?? matched);
    const others = otherRows(second, matched, week, graded, tolerances).map((x) => x.row);
    const all = others.length ? weekOfAll([...week.workouts, ...others]) : null;
    return {
      weekStart,
      plannedCount: week.plannedCount,
      completedCount: week.completedCount,
      plannedM: plannedMidpointMetres(known),
      plannedMinM: ends.min,
      plannedMaxM: ends.max,
      ranM: Math.round(acts.reduce((sum, a) => sum + a.distance, 0)),
      ...(all ? {
        all: {
          plannedCount: all.plannedCount,
          completedCount: all.completedCount,
          // As the week counts them: not an optional one, not one we can't judge.
          plannedM: plannedMidpointMetres([...known, ...others.filter((w) => !w.planned.optional && !w.notJudged).map((w) => w.planned)]),
        },
      } : {}),
    };
  });
}
