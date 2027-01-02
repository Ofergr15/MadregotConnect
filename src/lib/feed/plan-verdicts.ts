import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { activityLocalDateStr, planWeekStartOf } from '@/lib/utils';
import { assessWorkout, buildPlannedWorkout, type WorkoutAdherence } from '@/lib/academy/adherence';
import { paceBandOn, paceBandTolerancesFor } from '@/lib/pace-band/server';
import { loadAcademySettings } from '@/lib/academy/settings-server';
import type { Lane } from '@/lib/academy/group-lane';
import { loadAttendedLanes, loadPackLanes } from '@/lib/groups/pack-history';
import { pickPlanned, resolveRanLane, retargetToLane } from '@/lib/plan-execution/ran-lane';
import { keptRecordings, readCopyMatches, readRunMatches, saveResolvedLane, type RunMatch } from '@/lib/plan-execution/run-match';
import { toExecutionSummary, type ExecutionRep, type ExecutionSummary } from '@/lib/plan-execution/verdict';
import { dayLateSince, lateGrades } from '@/lib/plan-execution/day-late';
import { resolveDominantPace } from '@/lib/plan-execution/dominant-pace';
import { mainPartsOf } from '@/lib/plan-execution/main-parts';
import { scoreRules, scoreRun, type RulesOn } from '@/lib/plan-execution/score-rules';
import { lapsTogether, loadPieces, piecesSince, together, togetherFacts } from '@/lib/plan-execution/pieces';
import type { GradedRun } from '@/lib/plan-execution/one-truth';
import { readSession, workRan } from '@/lib/plan-execution/session-laps';
import { satelliteIds } from '@/lib/plan-execution/satellite';
import { effortReportFor, segmentReportFor, stepLaps } from '@/lib/plan-execution/resolve';
import { PLAN_STATUSES } from '@/lib/plans/plan-status';
import { laneWeek, raceKey, staffRaces, type StaffRace } from '@/lib/plans/race-days';
import { isEitherOfTwo } from '@/lib/plans/run-workout';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import { flattenPlannedSteps, type EffortReport, type EffortRequirement } from '@/lib/academy/segments';
import { dominantBlock, gradePlanBlocks, traceFromLaps, traceFromStream, type BlockReport } from '@/lib/academy/execution';
import { dominantWatchStep, gradeWatchSteps, partialWatchStep, type WatchStepReport } from '@/lib/academy/watch-steps';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import type { ExecutedWorkout } from '@/lib/garmin/executed-workout';
import type { ActivityStream } from '@/lib/garmin/streams';
import { isOptionalWorkout } from '@/lib/plans/normalize-plan';
import type { ParsedWorkout } from '@/lib/ai/types';
import { workoutDistanceMeters } from '@/lib/workout-distance';
import { writtenKmRange } from '@/lib/plans/plan-range';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { loadNoClubWeek, planRowsOrThrow } from '@/lib/plans/club-week';
import { errorCode } from '@/lib/errors/swallowed';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

type SupabaseServer = ReturnType<typeof createServerClient>;

/**
 * The accuracy ring on a feed card — "did this run match the plan?".
 *
 * Distance and duration come from the run's totals, which is what those questions
 * are about. Pace does NOT: a plan of "2 km easy, 20 km at 4:25, 8 strides" is three
 * paces and the run's average is none of them, so pace is graded per block over the
 * stretch of the run each block was written about (`gradePlanBlocks`). The laps ride
 * along on the select the feed already does, so this stays a fixed number of queries.
 *
 * When the run was driven by a structured workout, that stretch is not searched for at
 * all — `gradeWatchSteps` reads the step the watch says each lap was. One extra query
 * per page fetches those step lists, and it is worth it because the search's answer is
 * an estimate in exactly the cases the club cares most about: a timed block's length
 * has to be guessed through its target pace (measured: 4:36 estimated vs 4:42 actual on
 * a 120-minute block), and an athlete running a workout of their own making gets graded
 * against a plan they never followed.
 *
 * Stored laps only — never a Garmin call, because a list request cannot make one
 * per row. That is the single difference from what tapping the card computes
 * (`?verdict=1` on the segments route), which will fetch and cache the reps for a
 * run nobody has opened yet and can therefore grade a session this loader leaves
 * ungraded. The scores never disagree; the card sometimes has an answer where the
 * feed has none, and never the reverse.
 *
 * Grading is not re-implemented here: `assessWorkout` on the same lane
 * resolution, the same block/watch-step pace resolution the segments route does,
 * and `segmentReportFor` on the same laps — all handed to the same `buildVerdict`
 * the detail card and the coach's compliance table use, so one run cannot come out
 * as two different scores on two screens. What IS new is doing it for a page of
 * runs in a fixed number of queries instead of one round trip per run — which is
 * what let the client-side fetch behind every card go away.
 *
 * Note what this does NOT emit: a score for a structured session whose reps
 * nobody could read. `buildVerdict` returns `ungraded` there, and the badge is
 * dropped. The predecessor of this loader reduced the same inputs to a word and
 * fell back to the whole-run metrics, which put a green "on plan" on any interval
 * session where the athlete covered the distance at entirely the wrong pace —
 * the one output this feature must never produce, on the app's landing page.
 */
export type FeedPlanVerdict = ExecutionSummary & {
  /**
   * What the run was graded against, for a client that has no copy of the plan: the native feed
   * card caps a short run's ring by the planned distance, and a run outside the week the app has
   * saved (an older card, someone else's run for staff) has no plan on the device to read it from.
   * Kilometres to one decimal, the lane's workout midpoint (`workoutDistanceMeters`); null when the
   * workout has no distance to speak of (a timed session with no pace to estimate it).
   */
  plannedKm: number | null;
  /** The two ends, km, when the coach wrote a range ("8–13"): the run is judged by them, not by `plannedKm`. Absent otherwise. */
  plannedKmMin?: number;
  plannedKmMax?: number;
  /** The planned workout's type as `classifyWorkout` names it; null if it can't be classified. */
  plannedType: WorkoutType | null;
  /**
   * The session's main block — the stretch the pace was graded over, warm-up and cool-down
   * excluded — as the run detail's `paceScope` describes it (`resolveDominantPace`: the
   * watch's dominant step, else the dominant searched block, else a cut-short watch step).
   * `plannedKm` is the whole block, every repeat included, one decimal; null when the block
   * was written in time (its length would only be an estimate) or isn't known. `ranKm` is how
   * much of it was run, one decimal; null when unknown. The whole object is null when there is
   * no main block: a one-step plan (an easy run — the block would be the whole run), or
   * nothing could be located.
   */
  mainBlock: MainBlock | null;
  /**
   * The main block's repeats: `total` asked for, `inBand` of them run inside the target pace
   * band (the same band, tolerance included, the rep counts on the run detail use). Null when
   * the main block is not a repeat set (fewer than 2 repeats) or nothing could count its reps.
   */
  reps: MainBlockReps | null;
  /** The main block's actual average pace, sec/km, rounded; null when unknown. */
  blockPaceSec: number | null;
  /** The main block's target pace, sec/km: the middle of its planned band; null when unknown. */
  targetPaceSec: number | null;
  /**
   * The plan has a pace and no step of the watch's workout carried one, so there is no score: `score`, `reps` and the
   * two paces are null, the facts of the plan stay. Only present when true.
   */
  noPaceTargets?: true;
};

export interface MainBlock {
  plannedKm: number | null;
  ranKm: number | null;
}

export interface MainBlockReps {
  inBand: number;
  total: number;
}

export type MainBlockPace = Pick<FeedPlanVerdict, 'reps' | 'blockPaceSec' | 'targetPaceSec'>;

const NO_BLOCK_PACE: MainBlockPace = { reps: null, blockPaceSec: null, targetPaceSec: null };

const secOrNull = (v: number | null | undefined): number | null =>
  v != null && Number.isFinite(v) && v > 0 ? Math.round(v) : null;

/** The middle of a planned band; one edge when only one is written. */
const bandMid = (min: number | null | undefined, max: number | null | undefined): number | null => {
  const lo = secOrNull(min);
  const hi = secOrNull(max);
  if (lo != null && hi != null) return Math.round((lo + hi) / 2);
  return lo ?? hi;
};

/** A repeat requirement that is the work, not the warm-up or cool-down, and that the laps could read. */
const isWorkRepeat = (r: EffortRequirement): boolean =>
  r.verifiable && r.needed >= 2 && r.stepType !== 'warmup' && r.stepType !== 'cooldown';

/**
 * `reps` / `blockPaceSec` / `targetPaceSec` off the reports already computed for the row:
 * no extra read.
 *
 * Same main block `mainBlockFacts` names (`resolveDominantPace`'s order: the watch's dominant
 * step, else the dominant searched block, else a cut-short watch step).
 *  - A watch step reports its own repeats: `plannedRepeats` asked, `onTargetRepeats` in band,
 *    and its pace over every repeat run.
 *  - A searched block is one stretch of the distance axis, so for a repeat set it is one rep.
 *    The reps are then the order-free effort count (`effortReportFor`, the coach table's
 *    "15 of 19 reps at target") for the requirement in the block's band, and the pace is the
 *    mean of the reps it credited.
 *  - Neither located (reps too short to be a block, e.g. 8×400): the main repeat set is the
 *    effort requirement with the most planned metres; nothing else is said about a stretch
 *    that could not be placed.
 * Never throws.
 */
export function mainBlockPaceFacts(watched: WatchStepReport | null, blocks: BlockReport | null, efforts: EffortReport | null): MainBlockPace {
  const { reps, blockPaceSec, targetPaceSec } = mainBlockPace(watched, blocks, efforts);
  return { reps, blockPaceSec, targetPaceSec };
}

type PaceEdges = { min?: number | null; max?: number | null };

/** The same, with the two ends of the target that `targetPaceSec` is the middle of. */
function mainBlockPace(
  watched: WatchStepReport | null,
  blocks: BlockReport | null,
  efforts: EffortReport | null,
): MainBlockPace & { band?: PaceEdges } {
  try {
    const step = watched ? dominantWatchStep(watched) : null;
    const block = step || !blocks ? null : dominantBlock(blocks);
    const partial = step || block || !watched ? null : partialWatchStep(watched);
    const watchStep = step ?? partial;
    if (watchStep) {
      return {
        reps: watchStep.plannedRepeats >= 2
          ? { inBand: Math.min(watchStep.onTargetRepeats, watchStep.plannedRepeats), total: watchStep.plannedRepeats }
          : null,
        blockPaceSec: secOrNull(watchStep.actualPace),
        targetPaceSec: bandMid(watchStep.plannedPaceMin, watchStep.plannedPaceMax),
        band: { min: watchStep.plannedPaceMin, max: watchStep.plannedPaceMax },
      };
    }
    const work = (efforts?.requirements ?? []).filter(isWorkRepeat);
    const req = block
      ? work.find(r => r.paceMin === block.plannedPaceMin && r.paceMax === block.plannedPaceMax) ?? null
      : [...work].sort((a, b) => b.needed * b.distanceM - a.needed * a.distanceM)[0] ?? null;
    const repsPace = req && req.paces.length
      ? req.paces.reduce((sum, p) => sum + p, 0) / req.paces.length
      : null;
    if (block) {
      return {
        reps: req ? { inBand: Math.min(req.found, req.needed), total: req.needed } : null,
        blockPaceSec: secOrNull(repsPace ?? block.actualPace),
        targetPaceSec: bandMid(block.plannedPaceMin, block.plannedPaceMax),
        band: { min: block.plannedPaceMin, max: block.plannedPaceMax },
      };
    }
    if (req) {
      return {
        reps: { inBand: Math.min(req.found, req.needed), total: req.needed },
        blockPaceSec: secOrNull(repsPace),
        targetPaceSec: bandMid(req.paceMin, req.paceMax),
        band: { min: req.paceMin, max: req.paceMax },
      };
    }
    return NO_BLOCK_PACE;
  } catch {
    return NO_BLOCK_PACE;
  }
}

/** `plannedKm` (and its written range) / `plannedType` off the workout a run was graded against. Never throws. */
export function plannedFacts(planned: ParsedWorkout): Pick<FeedPlanVerdict, 'plannedKm' | 'plannedKmMin' | 'plannedKmMax' | 'plannedType'> {
  let plannedKm: number | null = null;
  let plannedType: WorkoutType | null = null;
  try {
    const m = workoutDistanceMeters(planned);
    plannedKm = Number.isFinite(m) && m > 0 ? Math.round(m / 100) / 10 : null;
  } catch { /* no distance */ }
  try {
    plannedType = classifyWorkout(planned);
  } catch { /* unclassifiable */ }
  const range = writtenKmRange(planned);
  return { plannedKm, ...(range ? { plannedKmMin: range.min, plannedKmMax: range.max } : {}), plannedType };
}

const km1 = (m: number | null | undefined): number | null =>
  m != null && Number.isFinite(m) && m > 0 ? Math.round(m / 100) / 10 : null;

/**
 * `mainBlock` off the same watch-step and block reports the pace row was resolved from.
 * Through `resolveDominantPace` itself, so the feed names the stretch the run detail names.
 * Never throws.
 */
export function mainBlockFacts(
  planned: ParsedWorkout,
  gradedPace: WorkoutAdherence['pace'],
  watched: WatchStepReport | null,
  blocks: BlockReport | null,
): MainBlock | null {
  try {
    // A one-step plan ("10 km easy", "22 km at 4:45") has nothing to exclude: the block IS
    // the run, and `plannedKm` already says it. Not `classifyWorkout(...) === 'easy'` — that
    // is its fallback for any session named by date, a warm-up + tempo included.
    if (flattenPlannedSteps(planned).length <= 1) return null;
    // Asked even where the verdict itself withholds `paceScope` (a watch run read by the
    // steps actually run): which stretch was the main block doesn't depend on that choice.
    const { paceScope } = resolveDominantPace(gradedPace, watched, blocks);
    if (!paceScope) return null;
    // A watch step written in time already comes back with no planned distance. A searched
    // block written in time carries a length estimated through its pace — not the coach's km.
    const byTime = paceScope.source !== 'watch' && !!blocks && !!dominantBlock(blocks)?.lengthEstimated;
    return {
      plannedKm: byTime ? null : km1(paceScope.plannedLengthM),
      ranKm: km1(paceScope.ranLengthM),
    };
  } catch {
    return null;
  }
}

/** Who is looking — the ring is theirs, or they are staff. See `visibleRuns`. */
export interface VerdictViewer {
  athleteId: string | null;
  isStaff: boolean;
}

/** What the pack's card reads of each graded run beside the summary (lib/packs/pace-view). Asked for with `strict` alone. */
export type PackRead = Map<string, {
  /** The main part: its pace and the ends of its target. null = no pace to speak of. */
  main: { paceSec: number; min: number; max: number } | null;
  /** One for each step of the plan, in the order they are run. null = the watch's laps do not line up with them. */
  steps: Array<Pick<ExecutionRep, 'plannedPaceMax' | 'actualPace'>> | null;
}>;

/** What the loader needs off each activity row on the page. */
export interface VerdictActivityRow {
  id: string;
  athlete_id: string;
  activity_type?: string | null;
  start_time: string;
  distance?: number | null;
  duration?: number | null;
  moving_duration?: number | null;
  average_pace?: number | null;
  /** The watch's lap markers, as stored. Unnarrowed on purpose — `traceFromLaps`
   *  reads only distance and duration, and a row that predates lap storage simply
   *  has none, which drops pace back to the whole-run answer. */
  laps?: unknown;
}


/**
 * The step list for each watch-driven run on the page, keyed by activity id.
 *
 * Its own query rather than a column on `FEED_SELECT`: that select's callers throw on
 * error, so one unapplied migration there takes the club's landing page down. Here a
 * missing column returns an empty map and every run falls back to the distance search —
 * which is what the feed shipped yesterday, so nothing regresses.
 */
async function executedWorkoutsFor(
  supabase: SupabaseServer,
  activityIds: string[],
  strict: boolean,
): Promise<Map<string, ExecutedWorkout>> {
  const out = new Map<string, ExecutedWorkout>();
  if (activityIds.length === 0) return out;
  // An academy's week is hundreds of runs, and their ids are part of the request's line: a hundred at a time, where a failed read counts.
  const size = strict ? 100 : activityIds.length;
  const parts = Array.from({ length: Math.ceil(activityIds.length / size) }, (_, i) => activityIds.slice(i * size, (i + 1) * size));
  const all = await Promise.all(parts.map(async (ids) => supabase
    .from('athlete_activities')
    .select('id, executed_workout')
    .in('id', ids)
    .not('executed_workout', 'is', null)));
  for (const { error } of all) if (error && strict && !isMissingColumn(error)) throw error;
  if (all.some((res) => res.error)) return out;
  for (const row of all.flatMap((res) => res.data || [])) {
    const workout = row.executed_workout as ExecutedWorkout | null;
    if (workout?.steps?.length) out.set(row.id, workout);
  }
  return out;
}

/**
 * One run asked about for its own page (plan-execution/run-page-score), not for a card. The page grades blocks over
 * the stored stream where a card has only the laps, and it shows no score in the cases `pageShowsNoScore` names.
 */
export interface AsRunPage { stream: ActivityStream | null }

/**
 * The app's RunWatchPlan.isMissingPaces: the plan has a pace and no step of the watch's workout carried one, neither as a
 * target nor in its text (how the club's week is sent), so what the runner did is not judged by the plan's pace. No steps
 * stored says nothing about them.
 */
function watchHadNoPaces(a: { watched: WatchStepReport | null; paceBandMin: number | null; scopeSource: string | undefined }): boolean {
  return !!a.watched?.steps.length && (a.paceBandMin ?? 0) > 0 && a.scopeSource !== 'watch'
    && a.watched.steps.every(s => !s.graded && s.plannedPaceMin == null && s.plannedPaceMax == null);
}

/**
 * Runs the page leaves without a score although the grading gives one, or grades by something this loader does not read:
 *  - a session written in heart rate (the page grades it on the runner's own heart rate);
 *  - a plan with paces run by a workout whose steps carried none (the app's RunWatchPlan.isMissingPaces);
 *  - a day with two required workouts, or a run matched to another day's: the app may read the run against the other one.
 */
function pageShowsNoScore(a: {
  planned: ParsedWorkout; dayPlans: ParsedWorkout[]; dayOfWeek: number; watched: WatchStepReport | null; paceBandMin: number | null; scopeSource: string | undefined;
}): boolean {
  if (flattenPlannedSteps(a.planned).some(s => s.hrTarget)) return true;
  if (watchHadNoPaces(a)) return true;
  return a.planned.dayOfWeek !== a.dayOfWeek || a.dayPlans.filter(w => !isOptionalWorkout(w)).length > 1;
}

/**
 * Grade a page of feed activities against their days' plans.
 *
 * Best-effort by construction: the feed is the app's landing page and a missing
 * plan, an unmigrated column or a bad row must cost it nothing. Anything that
 * goes wrong leaves that activity out of the map, and a card with no entry simply
 * shows no badge.
 */
export async function loadFeedPlanVerdicts(
  supabase: SupabaseServer,
  rows: VerdictActivityRow[],
  viewer: VerdictViewer,
  asRunPage?: AsRunPage,
  copies?: Map<string, string>,
  /** For an answer about other people (lib/packs/pace-view): a failure throws instead of leaving badges out, and no lane is written. */
  strict = false,
  pack?: PackRead,
  inside?: Inside,
): Promise<Map<string, FeedPlanVerdict>> {
  const rules = scoreRules(supabase, { orThrow: strict });
  rules.catch(() => {}); // awaited further on, where a failure is thrown; until then it is not an unhandled one
  const grade = (some: VerdictActivityRow[], sure: boolean) => gradeKept(supabase, some, viewer, rules, asRunPage, copies, strict, pack, inside, sure);
  if (strict || inside) return grade(rows, true);
  const rulesOn = await rules, covered = (r: VerdictActivityRow) => !!rulesOn(activityLocalDateStr(r.start_time)).oneTruth && seenBy(viewer, r);
  if (!rows.some(covered)) return grade(rows, false);
  // `score_one_truth`: a failed read is never another score. Those runs have no badge this time and no lane written, and the next read
  // tries again; the rest of the page is graded as ever.
  try { return await grade(rows, true); } catch (err) {
    console.error('Feed plan verdicts failed (badge omitted):', errorCode(err));
    return grade(rows.filter(r => !covered(r)), false);
  }
}

/** The page graded, a copy the grids drop with the score of the recording they keep. `sure`: a failed read throws. */
async function gradeKept(
  supabase: SupabaseServer, rows: VerdictActivityRow[], viewer: VerdictViewer, rules: Promise<RulesOn>, asRunPage: AsRunPage | undefined,
  copies: Map<string, string> | undefined, strict: boolean, pack: PackRead | undefined, inside: Inside | undefined, sure: boolean,
): Promise<Map<string, FeedPlanVerdict>> {
  const swap = copies ? null : await otherRecordings(supabase, rows.filter(r => seenBy(viewer, r)), await rules);
  if (!swap) return gradeRuns(supabase, rows, viewer, rules, asRunPage, copies, strict, pack, inside, sure);
  // A copy the grids drop has the score of the recording they keep: one run.
  const out = new Map<string, FeedPlanVerdict>(), every = new Map<string, GradedRun>();
  const graded = await gradeRuns(supabase, [...new Map(rows.map(r => swap.get(r.id) ?? r).map(r => [r.id, r])).values()], viewer, rules, asRunPage && { stream: null }, undefined, strict, pack, inside && { ...inside, every }, sure);
  for (const { id } of rows) {
    const from = swap.get(id)?.id ?? id, card = graded.get(from), run = every.get(from), read = pack?.get(from);
    if (card) out.set(id, { ...card, activityId: id });
    if (read) pack?.set(id, read);
    if (run) inside?.every.set(id, { ...run, verdict: { ...run.verdict, activityId: id } });
  }
  return out;
}

/** For the readers of plan-execution/one-truth.ts: every run's whole verdict, a failed read thrown, and nothing written when `readOnly`. */
export interface Inside { every: Map<string, GradedRun>; readOnly?: boolean }

/** A running plan's score is the runner's own, and staff's. */
const seenBy = (viewer: VerdictViewer, r: VerdictActivityRow) =>
  (!r.activity_type || PR_RUN_TYPES.includes(r.activity_type)) && (viewer.isStaff || (!!viewer.athleteId && r.athlete_id === viewer.athleteId));

/** `score_one_truth`: the runs that are a dropped copy, each with the row of the recording that is kept. Null = none, and nothing is read before its first day. Not read throws. */
async function otherRecordings(supabase: SupabaseServer, runs: VerdictActivityRow[], rulesOn: RulesOn): Promise<Map<string, VerdictActivityRow> | null> {
  const covered = runs.filter(r => rulesOn(activityLocalDateStr(r.start_time)).oneTruth);
  const kept = covered.length ? await keptRecordings(supabase, covered, { orThrow: true }) : new Map<string, string>();
  if (!kept.size) return null;
  const { data, error } = await supabase.from('athlete_activities')
    .select('id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, laps').in('id', [...new Set(kept.values())]);
  if (error) throw error;
  const rowOf = new Map(((data ?? []) as unknown as VerdictActivityRow[]).map(r => [r.id, r]));
  return new Map([...kept].flatMap(([copy, id]) => (rowOf.has(id) ? [[copy, rowOf.get(id)!] as const] : [])));
}

async function gradeRuns(
  supabase: SupabaseServer,
  rows: VerdictActivityRow[],
  viewer: VerdictViewer,
  scoring: Promise<RulesOn>,
  asRunPage?: AsRunPage,
  /** Recordings the caller dropped, each with the one it kept (academy/twins.ts): a match on the dropped one is the kept one's.
   *  Unset: they are looked for here, for the runs with no match of their own. */
  copies?: Map<string, string>,
  strict = false,
  pack?: PackRead,
  inside?: Inside,
  /** A failed read throws, instead of being taken for an answer that grades the run by something else. */
  sure = false,
): Promise<Map<string, FeedPlanVerdict>> {
  const out = new Map<string, FeedPlanVerdict>();
  // A running plan grades runs; a ride on a plan day isn't a failed workout.
  // And a score is the athlete's own: staff grade the club because that is the
  // job, everyone else gets a ring on their own runs only. Filtering here rather
  // than at render time is both the enforcement point and the cheap path — a
  // member's 20-card club page usually contains two of their own runs, so this
  // grades two rows instead of twenty.
  const runs = rows.filter(r => seenBy(viewer, r));
  if (runs.length === 0) return out;
  const shown = new Set(runs.map(r => r.id));
  const dropped = [...(copies ?? [])].filter(([, kept]) => shown.has(kept));

  const orThrow = { orThrow: sure };
  /** What a failed read is taken for; under `sure` it stays a failure. */
  const orElse = <T,>(value: T) => (err: unknown): T => { if (sure) throw err; return value; };
  try {
    const athleteIds = [...new Set(runs.map(r => r.athlete_id))];
    // Saturday's workout done on Sunday is graded by the week before (plan-execution/day-late.ts).
    const late = await lateGrades(supabase, await dayLateSince(supabase), runs);
    const weekOf = (r: VerdictActivityRow) => late.get(r.id)?.week ?? planWeekStartOf(activityLocalDateStr(r.start_time));
    const weeks = [...new Set(runs.map(weekOf))];

    // Lanes, individual plans, shared plans, the tolerance settings and the watch's
    // step lists are five independent reads — the feed's critical path, so they go
    // out together. Published weeks only (PLAN_STATUSES): a draft is the coach
    // mid-edit, and a red "off plan" chip for a week nobody was asked to run is
    // worse than no chip.
    //
    // The laps need no read of their own — they ride along on `FEED_SELECT`. They are
    // what keeps an interval session gradeable here: without them a structured
    // workout's entire content, its per-rep paces, is unreadable, so `buildVerdict`
    // correctly refuses to score it and the card loses its ring. Nothing off them
    // reaches the client; only the five-field summary crosses the wire.
    const [laneOn, indivRes, sharedRes, settings, executed, runMatches, satellites, paceBandIsOn, noClub, piecesFor, attendedOn, rulesOn] = await Promise.all([
      // The pack each runner was in ON the run's day, not today's (migration 145).
      loadPackLanes(supabase, athleteIds),
      supabase
        .from('weekly_plans').select('week_start_date, athlete_id, status, parsed_workouts, created_at')
        .in('week_start_date', weeks).in('athlete_id', athleteIds)
        .order('created_at', { ascending: false }),
      supabase
        .from('weekly_plans').select('week_start_date, parsed_workouts, created_at')
        .eq('coach_id', COACH_ID).in('week_start_date', weeks).is('athlete_id', null)
        .in('status', PLAN_STATUSES)
        .order('created_at', { ascending: false }),
      loadAcademySettings(orThrow),
      executedWorkoutsFor(supabase, runs.map(r => r.id), sure),
      // The plan slot each run was matched to (a session run a day or two early is
      // graded against its own day) and any "I ran with pack N" the runner gave.
      // Unread, no score at all, as with the packs (the catch below; the feed itself opens).
      readRunMatches(supabase, [...runs.map(r => r.id), ...dropped.map(([id]) => id)]).then(async (own) => {
        if (!copies) return { own, copied: await readCopyMatches(supabase, runs.filter(r => !own.has(r.id)), orThrow) };
        const copied = new Map<string, RunMatch>();
        for (const [id, kept] of dropped) if (own.has(id) && !copied.has(kept)) copied.set(kept, own.get(id)!);
        return { own, copied };
      }),
      // Warm-ups and cool-downs saved on their own are part of a session, never a try at it.
      // Depends only on the runs, so it rides in this batch instead of a round trip after it.
      satelliteIds(supabase, runs, orThrow).catch(orElse(new Set<string>())),
      // `pace_band_setting` — one fixed read, in this wave so it costs no round trip.
      paceBandOn(supabase, orThrow),
      // Whose week the club's is not (an academy trainee with no pack, a youth): never graded against it.
      loadNoClubWeek(supabase, athleteIds, orThrow),
      piecesSince(supabase, orThrow).then((since) => loadPieces(supabase, runs, since, orThrow)),
      // The pack each runner was marked in on the day. Depends on the runs alone, so it waits for nothing here.
      loadAttendedLanes(
        supabase, runs.map(r => r.athlete_id), runs.map(r => activityLocalDateStr(r.start_time)), orThrow,
      ).catch(orElse(() => null)),
      scoring,
    ]);
    // The pace band per runner while `pace_band_setting` is on; the club's (±10) for all otherwise.
    const tolerancesFor = await paceBandTolerancesFor(supabase, settings.tolerances, athleteIds, paceBandIsOn, orThrow);

    // Newest-first from the queries, so the FIRST row seen for a key wins and
    // duplicate plans for one week resolve the same way the segments route does.
    const indivByKey = new Map<string, unknown>();
    // Failed is not "no week of their own": the club's would be graded in its place. No badge this time.
    // Read with the drafts, for a race that staff wrote is always one (plans/race-days.ts). Every other draft is dropped.
    const ownRows = planRowsOrThrow(indivRes);
    const races = staffRaces(ownRows);
    for (const p of ownRows) {
      if (!(PLAN_STATUSES as readonly string[]).includes(p.status ?? '')) continue;
      const key = `${p.athlete_id}|${p.week_start_date}`;
      if (!indivByKey.has(key)) indivByKey.set(key, p.parsed_workouts);
    }
    if (sure && sharedRes.error) throw sharedRes.error;
    const sharedByWeek = new Map<string, unknown>();
    for (const p of sharedRes.data || []) {
      if (!sharedByWeek.has(p.week_start_date)) sharedByWeek.set(p.week_start_date, p.parsed_workouts);
    }
    if (indivByKey.size === 0 && sharedByWeek.size === 0 && races.size === 0) return out;

    // laneWorkouts runs splitIntoGroups, which is not free, so cache per
    // (plan, lane) rather than per activity — a club page is one plan and three
    // lanes, not twenty plans.
    const laneCache = new Map<string, ParsedWorkout[]>();
    const workoutsFor = (parsed: unknown, cacheKey: string, lane: Lane, race?: StaffRace) => {
      const key = `${cacheKey}|${lane}`;
      let cached = laneCache.get(key);
      if (!cached) {
        cached = laneWeek(parsed, lane, race);
        laneCache.set(key, cached);
      }
      return cached;
    };

    const laneWrites: Promise<void>[] = [];
    for (const row of runs) {
      if (satellites.has(row.id)) continue;
      const date = activityLocalDateStr(row.start_time);
      const weekStart = weekOf(row);
      const assigned = laneOn(row.athlete_id, date) as Lane;
      // The athlete's own plan wins over the club-wide one, as everywhere else.
      const indiv = indivByKey.get(`${row.athlete_id}|${weekStart}`);
      const parsed = indiv ?? (noClub(row.athlete_id, weekStart) ? undefined : sharedByWeek.get(weekStart));
      const race = races.get(raceKey(row.athlete_id, weekStart));
      if (!parsed && !race) continue;
      const cacheKey = race ? `r:${row.athlete_id}:${weekStart}` : indiv ? `i:${row.athlete_id}:${weekStart}` : `s:${weekStart}`;
      const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
      const own = runMatches.own.get(row.id);
      const saturday = late.get(row.id);
      const match = saturday?.match ?? own ?? runMatches.copied.get(row.id);
      const plannedFor = (l: Lane) => pickPlanned(workoutsFor(parsed, cacheKey, l, race), dayOfWeek, match?.workoutKey);
      const laps = normalizeStoredLaps(row.laps);
      const workout = executed.get(row.id);
      // The pack this run was run with (ran-lane.ts) — the same resolution the run
      // detail makes, so the ring and the detail grade one lane.
      // The pack this run was run with (ran-lane.ts): moved off the assigned pack only
      // on evidence, never on pace, and read back from the match row (227) when another
      // surface already resolved it — so the ring and the detail grade ONE lane (Q27-3).
      const ran = resolveRanLane({
        assigned,
        override: match?.ranLane ?? null,
        stored: match ? { lane: match.resolvedLane, source: match.laneSource } : null,
        attended: attendedOn(row.athlete_id, date),
        executed: workout,
        pushedLane: laneOn(row.athlete_id, weekStart),
        plannedFor,
      });
      const lane = plannedFor(ran.lane) ? ran.lane : assigned;
      const laneSource = lane === ran.lane ? ran.source : 'assigned';
      if (!strict && !inside?.readOnly) laneWrites.push(saveResolvedLane(supabase, row.id, { lane, source: laneSource }, saturday && saturday.on !== row.id ? null : own)); // the lane is written on a run's own match only
      const planned = plannedFor(lane);
      if (!planned || isEitherOfTwo(workoutsFor(parsed, cacheKey, lane, race), date, match?.workoutKey, !!indiv)) continue;
      const tolerances = tolerancesFor(row.athlete_id);
      // A workout recorded in pieces: the main part is graded with the figures of all of them.
      const found = piecesFor(row, workoutsFor(parsed, cacheKey, lane, race).filter(w => w.dayOfWeek === dayOfWeek));
      const pieces = found?.workout === planned ? found : null;

      const graded = assessWorkout(
        buildPlannedWorkout(planned, date),
        {
          id: row.id,
          date,
          distance: Number(row.distance) || 0,
          duration: Number(row.duration) || 0,
          movingDuration: row.moving_duration != null ? Number(row.moving_duration) : null,
          averagePace: row.average_pace != null ? Number(row.average_pace) : null,
          activityType: row.activity_type ?? undefined,
          ...(pieces ? together(pieces) : {}),
        },
        tolerances,
      );

      // Block-aligned pace where the laps allow it. The dominant (longest) graded
      // block is the one the session was mostly about, and its verdict replaces the
      // whole-run average's — which on a warm-up-plus-block session reads 8 s/km
      // slow no matter how well the block was run.
      //
      // The watch's own account of which step each lap was comes first when it exists,
      // because it is evidence where the block search is inference. Both funnel through
      // the same "one dominant step" rule, so a run cannot pick up two verdicts.
      const watched = workout
        ? gradeWatchSteps(retargetToLane(workout, lane, plannedFor)!, laps, lane, tolerances.paceSec)
        : null;
      // Only searched for when the watch has no answer — locating a block on the
      // distance axis is the expensive half of this loop, and on a page of twenty runs
      // it is worth not doing for the ones already answered. `dominantWatchStep` is a
      // pick over a handful of steps, so asking it here and again inside
      // `resolveDominantPace` costs nothing and keeps the two in step.
      const flat = flattenPlannedSteps(planned);
      const rules = rulesOn(date);
      const ranLaps = workout ? stepLaps({ laps: row.laps, executed_workout: workout }, laps) : laps;
      const joined = lapsTogether(ranLaps, pieces);
      // `score_one_truth`: laps that are clearly not the plan's steps one by one (plan-execution/session-laps.ts).
      const read = rules.oneTruth && ranLaps === laps ? readSession(flat, joined) : null;
      const allLaps = read?.laps ?? joined;
      const trace = watched && dominantWatchStep(watched) ? null : (pieces ? traceFromLaps(lapsTogether(laps, pieces)) : null) ?? traceFromStream(asRunPage?.stream) ?? traceFromLaps(read?.laps ?? laps);
      const blocks = trace ? gradePlanBlocks(flat, trace, tolerances.paceSec) : null;
      // The same substitution the segments route makes, through the same function:
      // the row is about one stretch of the run, and `comparedMin`/`comparedMax` are
      // what let `buildVerdict` score a structured session at all.
      // Read by the steps actually run (resolve.ts stepLaps), as the run page and
      // /api/plan-execution grade it — else the feed's ring is a third answer (10-23: 52%).
      const efforts = effortReportFor(planned, allLaps, tolerances.paceSec, rules.workOnly);
      const { pace, paceScope } = ranLaps !== laps ? { pace: graded.pace, paceScope: null } : resolveDominantPace(graded.pace, watched, blocks);

      const verdict = scoreRun({
        activityId: row.id,
        athleteId: row.athlete_id,
        adherence: { ...graded, pace },
        // The same `segmentReportFor` the detail card and the coach's table call,
        // on the same laps, so one run cannot come out as two different
        // percentages on two screens. `null` when nothing is stored — and on a
        // session whose whole content was per-rep paces, with no block or watch
        // step to grade either, that is what makes `buildVerdict` answer
        // `ungraded` rather than score the one metric left, distance, which
        // anyone who finished the session covered.
        segments: segmentReportFor(planned, allLaps, tolerances.paceSec, rules.workOnly, read?.lapFor),
        // And the order-free count beside it, for the ~85% of runs whose laps
        // cannot be aligned step by step: without it the ring on the feed scored
        // a session that was a set short on its distance and one block's pace.
        efforts,
        tolerances,
        workoutName: planned.name,
        paceScope,
        ...(rules.mainParts && ranLaps === laps ? { mainParts: mainPartsOf(watched, blocks) } : {}),
        wholeRunPace: pieces ? Number(row.average_pace) || null : graded.pace.actual,
        matchedLane: lane,
        laneSource,
      }, { planned, rules, laps: allLaps, lapFor: read?.lapFor, watched, blocks });
      // Only a real score earns a place on the card. `ungraded` (reps unread) and
      // `unplanned` (no workout that day) are both honest answers, but a ring
      // reading "—" on a scrolling feed is noise; the run's own detail explains
      // which it was and why.
      const noPaces = watchHadNoPaces({ watched, paceBandMin: verdict.paceBandMin, scopeSource: paceScope?.source });
      inside?.every.set(row.id, { verdict: { ...verdict, ...togetherFacts(pieces), ...(noPaces ? { status: 'ungraded' as const, score: null, direction: 'unknown' as const } : {}) }, planned, lane, laneSource, efforts, laps: allLaps, watched, paceSec: tolerances.paceSec, ownPlan: !!indiv });
      if (verdict.status !== 'graded') continue;
      if (asRunPage && pageShowsNoScore({
        planned, dayPlans: workoutsFor(parsed, cacheKey, lane, race).filter(w => w.dayOfWeek === dayOfWeek), dayOfWeek,
        watched, paceBandMin: verdict.paceBandMin, scopeSource: paceScope?.source,
      })) continue;
      // With no paces on the watch the run's page says no score, so neither does the card. The plan's facts stay: which workout it was,
      // and how much of it was run.
      const work = workRan(flat, read);
      if (pack) {
        const { blockPaceSec: paceSec, band } = mainBlockPace(watched, blocks, efforts);
        const min = band?.min || band?.max, max = band?.max || band?.min;
        pack.set(row.id, { main: !noPaces && paceSec && min && max ? { paceSec, min, max } : null, steps: verdict.repsAligned ? verdict.reps : null });
      }
      out.set(row.id, {
        ...toExecutionSummary(verdict),
        ...(noPaces ? { status: 'ungraded' as const, score: null, direction: 'unknown' as const, noPaceTargets: true as const } : {}),
        ...plannedFacts(planned),
        ...togetherFacts(pieces),
        // From the reports already computed above for this row: no extra read.
        mainBlock: mainBlockFacts(planned, graded.pace, watched, blocks) ?? (work ? { plannedKm: km1(work.plannedM), ranKm: km1(work.ranM) } : null),
        // Same reports again. Pace, so it travels inside planVerdict, which `maskHiddenStats`
        // drops whole when the athlete hid pace (lib/feed/project.ts).
        ...(noPaces ? NO_BLOCK_PACE : mainBlockPaceFacts(watched, blocks, efforts)),
      });
    }
    await Promise.allSettled(laneWrites);
  } catch (err) {
    if (sure) throw err;
    console.error('Feed plan verdicts failed (badge omitted):', errorCode(err));
  }
  return out;
}
