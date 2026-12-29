import type { createServerClient } from '@/lib/supabase/server';
import { loadFeedPlanVerdicts, type FeedPlanVerdict, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { loadActivityStream } from '@/lib/garmin/stream-store';
import { scoreRules } from '@/lib/plan-execution/score-rules';
import { activityLocalDateStr } from '@/lib/utils';
import { againstRange } from '@/lib/plans/plan-range';

/**
 * The score the run's own page will show, for words sent before anyone opens it (the push after a run). The page is
 * the app's: ScoreRingRule (Core/Club/ScoreRingRule.swift) decides which runs have a score at all and lowers a short one.
 * Null whenever the page shows none, shows another, or could still change its mind. Never a guess.
 */

/** ScoreRingRule: quality and long runs have a score; easy and progressive are "done". */
const SCORED_TYPES: ReadonlySet<string> = new Set(['intervals', 'tempo', 'fartlek', 'long_run']);
/** ScoreRingRule.distanceTolerance: shorter than this share of the plan, the page lowers the score. */
const SHORT_BELOW = 1 - 0.15;

/** `partsNotReps`: parts are missing and the plan has no repeats, so no words may speak of repeats (ExecutionVerdict). */
export type ShownScore = { score: number; direction: string; partsNotReps?: true };

/** Pure: the score of a graded run, or null when the page shows none or a lower one. `km` = what this recording ran;
 * a workout recorded in pieces is read with the km of them all (`togetherKm`), as the page reads it. */
export function scoreShown(v: FeedPlanVerdict, km: number): ShownScore | null {
  if (v.status !== 'graded' || v.score == null || v.direction === 'unknown') return null;
  if (!v.plannedType || !SCORED_TYPES.has(v.plannedType)) return null;
  if (cutShort(v, v.togetherKm ?? km)) return null;
  return { score: v.score, direction: v.direction, ...(v.partsNotReps ? { partsNotReps: true as const } : {}) };
}

/**
 * ScoreRingRule.capBasis + isShort: the main block against its plan when both are known, else the run against the plan.
 * Of a range the coach wrote, a block longer than its short end is the whole workout, so the run is read instead.
 */
function cutShort(v: FeedPlanVerdict, km: number): boolean {
  const range = v.plannedKmMin != null && v.plannedKmMax != null ? { min: v.plannedKmMin, max: v.plannedKmMax } : null;
  const { plannedKm, ranKm } = v.mainBlock ?? { plannedKm: null, ranKm: null };
  if (plannedKm != null && ranKm != null && !(range && plannedKm > range.min + 0.05)) return ranKm < plannedKm * SHORT_BELOW;
  if (range) return againstRange(km, range.min, range.max) === 'under';
  return v.plannedKm != null && km < v.plannedKm * SHORT_BELOW;
}

type RunRow = VerdictActivityRow & { garmin_workout_id?: number | null; executed_workout?: unknown };

/**
 * Has the page everything it grades by? Otherwise it fetches the laps or the watch's steps when it is opened
 * (api/academy/segments, step 3) and may answer another number.
 */
export function isSettled(row: Pick<RunRow, 'laps' | 'garmin_workout_id' | 'executed_workout'>): boolean {
  const laps = normalizeStoredLaps(row.laps);
  if (laps.length === 0) return false;
  return row.garmin_workout_id == null || (!!row.executed_workout && laps.some((l) => l.wktStepIndex != null));
}

export async function runPageScore(
  db: ReturnType<typeof createServerClient>,
  activityId: string,
): Promise<ShownScore | null> {
  let unread = false;
  const [{ data, error }, stream] = await Promise.all([
    db.from('athlete_activities')
      .select('id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, laps, garmin_workout_id, executed_workout')
      .eq('id', activityId).maybeSingle(),
    loadActivityStream(db, activityId, { orThrow: true }).catch(() => { unread = true; return null; }),
  ]);
  if (error || !data) return null;
  const row = data as unknown as RunRow;
  if (!isSettled(row)) return null;
  // Graded by its laps alone it may be another number than the page's: under `score_one_truth` there is none this time.
  if (unread && (await scoreRules(db))(activityLocalDateStr(row.start_time)).oneTruth) return null;
  const verdicts = await loadFeedPlanVerdicts(db, [row], { athleteId: row.athlete_id, isStaff: false }, { stream: stream?.series ?? null });
  const v = verdicts.get(row.id);
  return v ? scoreShown(v, (Number(row.distance) || 0) / 1000) : null;
}
