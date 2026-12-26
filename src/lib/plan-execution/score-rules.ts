import type { ParsedWorkout } from '@/lib/ai/types';
import type { WorkoutAdherence } from '@/lib/academy/adherence';
import { gradePlanBlocks, traceFromLaps, type BlockReport } from '@/lib/academy/execution';
import type { Lane } from '@/lib/academy/group-lane';
import { flattenPlannedSteps, isRestType, isSideType, type Lap } from '@/lib/academy/segments';
import { dominantWatchStep, gradeWatchSteps, type WatchStepReport } from '@/lib/academy/watch-steps';
import { resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import type { ExecutedWorkout } from '@/lib/garmin/executed-workout';
import type { StoredLap } from '@/lib/garmin/laps';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { resolveDominantPace } from './dominant-pace';
import { MAIN_PARTS_FROM, NO_WARMUP_FROM } from './grade-dates';
import { mainPartsOf } from './main-parts';
import { lapsTogether, type Pieces } from './pieces';
import { retargetToLane } from './ran-lane';
import { buildVerdict, type ExecutionVerdict, type VerdictInput } from './verdict';

/** The rules one run is scored by, by its own date. */
export interface ScoreRules {
  /** Row 115: every main part counts for the pace (./main-parts.ts). */
  mainParts: boolean;
  /** Row 180: the warm-up and the cool-down are not repetitions. */
  workOnly: boolean;
}
export const OLD_SCORE: ScoreRules = { mainParts: false, workOnly: false };
export type RulesOn = (runDate: string) => ScoreRules;

/**
 * Both switches in one read, asked only from the day before the first day in Israel (a runner's own day may begin earlier).
 * Until then nothing is read. Not read = the old score.
 */
export async function scoreRules(db: ReturnType<typeof createServerClient>): Promise<RulesOn> {
  const soon = addDaysToDateStr(israelToday(), 1);
  const due = ([['athlete_score_all_main_parts', MAIN_PARTS_FROM], ['athlete_score_no_warmup', NO_WARMUP_FROM]] as Array<[FeatureKey, string | null]>)
    .filter(([, from]) => from && soon >= from);
  if (!due.length) return () => OLD_SCORE;
  const { rows, failed } = await readEnablementRows(due.map(([key]) => key), db);
  const since = new Map(failed ? [] : due.filter(([key]) => resolveClubScope(key, rows ?? [])));
  const covers = (key: FeatureKey, date: string) => { const from = since.get(key); return !!from && date.slice(0, 10) >= from; };
  return (date) => ({ mainParts: covers('athlete_score_all_main_parts', date), workOnly: covers('athlete_score_no_warmup', date) });
}

/**
 * Row 180: where only the warm-up or the cool-down has a pace (the work is by heart rate, or free), no pace was asked of
 * the work. Without this the session would wait for a pace that nobody checks, and have no score at all.
 */
export function askedPace(pace: WorkoutAdherence['pace'], planned: ParsedWorkout, rules: ScoreRules): WorkoutAdherence['pace'] {
  if (!rules.workOnly || pace.plannedMin == null) return pace;
  const work = flattenPlannedSteps(planned).filter((s) => !isRestType(s.type) && !isSideType(s.type));
  if (!work.length || work.some((s) => !!s.paceMin)) return pace;
  return { ...pace, status: 'unknown', plannedMin: null, plannedMax: null, comparedMin: null, comparedMax: null };
}

/**
 * The pace a run is scored by, for the readers that used the whole run's average (/api/plan-execution, the academy's
 * weeks): the main part's own, exactly as the feed and the run page take it. Only where row 180 is on for the run and
 * the workout has parts: without its warm-up such a run would have a score there and none here.
 */
export function scoredPace(a: {
  pace: WorkoutAdherence['pace'];
  planned: ParsedWorkout;
  /** The run's own laps, and the same read by the steps it ran (resolve.ts stepLaps). */
  laps: StoredLap[];
  ranLaps: Lap[];
  executed: unknown;
  lane: Lane;
  plannedFor: (lane: Lane) => ParsedWorkout | undefined;
  pieces: Pieces | null | undefined;
  paceSec: number;
  rules: ScoreRules;
}): { pace: WorkoutAdherence['pace']; scope?: Pick<VerdictInput, 'paceScope' | 'wholeRunPace' | 'mainParts'>; watched?: WatchStepReport | null; blocks?: BlockReport | null } {
  const flat = flattenPlannedSteps(a.planned);
  if (!a.rules.workOnly || flat.filter((s) => !isRestType(s.type)).length < 2) return { pace: a.pace };
  const pace = askedPace(a.pace, a.planned, a.rules);
  if (a.ranLaps !== a.laps) return { pace };
  const onWatch = retargetToLane((a.executed ?? null) as ExecutedWorkout | null, a.lane, a.plannedFor);
  const watched = onWatch ? gradeWatchSteps(onWatch, a.laps, a.lane, a.paceSec) : null;
  const trace = watched && dominantWatchStep(watched) ? null : (a.pieces ? traceFromLaps(lapsTogether(a.laps, a.pieces)) : null) ?? traceFromLaps(a.laps);
  const blocks = trace ? gradePlanBlocks(flat, trace, a.paceSec) : null;
  const main = resolveDominantPace(pace, watched, blocks);
  return {
    pace: main.pace, watched, blocks,
    scope: { paceScope: main.paceScope, wholeRunPace: a.pace.actual, ...(a.rules.mainParts ? { mainParts: mainPartsOf(watched, blocks) } : {}) },
  };
}

/**
 * `buildVerdict`, and what row 180 owes a run cut short. 10 km of "2 easy + 17 at pace + 1" had a score only because its
 * warm-up was found; without it no whole part is left to check, and the run would go from 77 to no score. The pace of the
 * part it ended in is then the pace, and the distance and the time say how much is missing. Only for such a plan: one
 * whose warm-up has no pace has no score for this run today either.
 */
export function scoreRun(input: VerdictInput, a: { planned: ParsedWorkout; rules: ScoreRules; watched?: WatchStepReport | null; blocks?: BlockReport | null }): ExecutionVerdict {
  const verdict = buildVerdict(input);
  if (!a.rules.workOnly || verdict.status !== 'ungraded' || !input.adherence || !flattenPlannedSteps(a.planned).some((s) => isSideType(s.type) && s.graded)) return verdict;
  const { pace, paceScope } = resolveDominantPace(input.adherence.pace, a.watched ?? null, a.blocks ?? null, true);
  return paceScope ? buildVerdict({ ...input, adherence: { ...input.adherence, pace }, paceScope }) : verdict;
}
