import type { ParsedWorkout } from '@/lib/ai/types';
import { DEFAULT_TOLERANCES, type WorkoutAdherence } from '@/lib/academy/adherence';
import { gradePlanBlocks, traceFromLaps, type BlockReport } from '@/lib/academy/execution';
import type { Lane } from '@/lib/academy/group-lane';
import { findPlannedEfforts, flattenPlannedSteps, isRestType, isSideType, matchLapsToSteps, type Lap } from '@/lib/academy/segments';
import { dominantWatchStep, gradeWatchSteps, type WatchStepReport } from '@/lib/academy/watch-steps';
import { CLUB_SCOPE_ID, resolveClubScope, type FeatureKey } from '@/lib/features/flags';
import { readEnablementRows } from '@/lib/features/server';
import type { ExecutedWorkout } from '@/lib/garmin/executed-workout';
import type { StoredLap } from '@/lib/garmin/laps';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday, planWeekStartOf } from '@/lib/utils';
import { resolveDominantPace } from './dominant-pace';
import { MAIN_PARTS_FROM, NO_WARMUP_FROM, ONE_TRUTH_FROM } from './grade-dates';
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
  /** `score_one_truth`: every screen gives the run the feed's score, and laps that are not the plan's steps are read as what they are. */
  oneTruth?: true;
}
export const OLD_SCORE: ScoreRules = { mainParts: false, workOnly: false };
export type RulesOn = (runDate: string) => ScoreRules;
/** The switches as this process last read them. */
let lastRead: Map<FeatureKey, string | null> | null = null;

/**
 * The switches in one read, asked only from the day before the first day in Israel (a runner's own day may begin earlier).
 * Until then nothing is read. Not read = the old score; `orThrow`: it throws. With `score_one_truth` on when they were last read
 * they are taken as they were then: the old score would be another one than the runner has seen.
 */
export async function scoreRules(db: ReturnType<typeof createServerClient>, opts: { orThrow?: boolean } = {}): Promise<RulesOn> {
  const soon = addDaysToDateStr(israelToday(), 1);
  const due = ([['athlete_score_all_main_parts', MAIN_PARTS_FROM], ['athlete_score_no_warmup', NO_WARMUP_FROM], ['score_one_truth', ONE_TRUTH_FROM]] as Array<[FeatureKey, string | null]>)
    .filter(([, from]) => from && soon >= from);
  if (!due.length) return () => OLD_SCORE;
  const { rows, failed } = await readEnablementRows(due.map(([key]) => key), db);
  if (failed && opts.orThrow) throw new Error('the score switches were not read');
  if (failed && lastRead?.has('score_one_truth')) return rulesFrom(lastRead);
  const since = new Map(failed ? [] : due.filter(([key]) => resolveClubScope(key, rows ?? [])));
  // From the Sunday after it was turned on, never a week people have seen. No such day known = off.
  const set = Date.parse(rows?.find((r) => r.feature === 'score_one_truth' && r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID)?.set_at ?? '');
  const first = since.get('score_one_truth');
  if (first && Number.isNaN(set)) since.delete('score_one_truth');
  else if (first) { const sunday = addDaysToDateStr(planWeekStartOf(israelToday(new Date(set))), 7); since.set('score_one_truth', sunday > first ? sunday : first); }
  if (!failed) lastRead = since;
  return rulesFrom(since);
}

function rulesFrom(since: Map<FeatureKey, string | null>): RulesOn {
  const covers = (key: FeatureKey, date: string) => { const from = since.get(key); return !!from && date.slice(0, 10) >= from; };
  return (date) => ({ mainParts: covers('athlete_score_all_main_parts', date), workOnly: covers('athlete_score_no_warmup', date), ...(covers('score_one_truth', date) ? { oneTruth: true as const } : {}) });
}

/**
 * Row 180: where only the warm-up or the cool-down has a pace (the work is by heart rate, or free), no pace was asked of
 * the work. Without this the session would wait for a pace that nobody checks, and have no score at all.
 */
function askedPace(pace: WorkoutAdherence['pace'], planned: ParsedWorkout, rules: ScoreRules): WorkoutAdherence['pace'] {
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
  const onWatch = retargetToLane((a.executed ?? null) as ExecutedWorkout | null, a.lane, a.plannedFor);
  const watched = onWatch ? gradeWatchSteps(onWatch, a.laps, a.lane, a.paceSec) : null;
  const trace = watched && dominantWatchStep(watched) ? null : (a.pieces ? traceFromLaps(lapsTogether(a.laps, a.pieces)) : null) ?? traceFromLaps(a.laps);
  const blocks = trace ? gradePlanBlocks(flat, trace, a.paceSec) : null;
  // Read by its steps: the repetitions are the answer and the pace row stays the whole run's, as in the feed. What the watch and
  // the laps say goes along all the same, for a run cut short (`scoreRun`).
  if (a.ranLaps !== a.laps) return { pace: a.pace, watched, blocks, scope: { paceScope: null, wholeRunPace: a.pace.actual } };
  const main = resolveDominantPace(a.pace, watched, blocks);
  return {
    pace: main.pace, watched, blocks,
    scope: { paceScope: main.paceScope, wholeRunPace: a.pace.actual, ...(a.rules.mainParts ? { mainParts: mainPartsOf(watched, blocks) } : {}) },
  };
}

/**
 * `buildVerdict` under row 180. Only a run that has a score without this rule may have one with it, so what the old rule says
 * is asked first, of the same laps. Two such runs would lose theirs, for their warm-up was all that was found:
 *  - the work has no pace (`askedPace`): it is scored without one;
 *  - the run was cut short, and no whole part is left to check: 10 km of "2 easy + 17 at pace + 1" would go from 77 to no
 *    score. The pace of the part it ended in is the pace, and the distance and the time say how much is missing.
 */
export function scoreRun(input: VerdictInput, a: { planned: ParsedWorkout; rules: ScoreRules; /** The laps the repetitions were read from. */ laps: Lap[]; /** See MatchOptions. */ lapFor?: number[]; watched?: WatchStepReport | null; blocks?: BlockReport | null }): ExecutionVerdict {
  const verdict = buildVerdict(input);
  const flat = flattenPlannedSteps(a.planned);
  if (!a.rules.workOnly || !input.adherence || !flat.some((s) => isSideType(s.type) && s.graded)) return verdict;
  const paceSec = (input.tolerances ?? DEFAULT_TOLERANCES).paceSec;
  const before = buildVerdict({ ...input, ...(a.laps.length ? { segments: matchLapsToSteps(flat, a.laps, a.lapFor ? { paceSec, lapFor: a.lapFor } : paceSec), efforts: findPlannedEfforts(flat, a.laps, paceSec) } : {}) });
  if (before.status !== 'graded') return verdict;
  const { adherence } = input;
  const asked = input.paceScope ? adherence.pace : askedPace(adherence.pace, a.planned, a.rules);
  if (asked !== adherence.pace) return buildVerdict({ ...input, adherence: { ...adherence, pace: asked } });
  if (verdict.status !== 'ungraded') return verdict;
  const { pace, paceScope } = resolveDominantPace(adherence.pace, a.watched ?? null, a.blocks ?? null, true);
  return paceScope ? buildVerdict({ ...input, adherence: { ...adherence, pace }, paceScope }) : verdict;
}
