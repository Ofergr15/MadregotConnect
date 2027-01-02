import type { WatchStepReport } from '@/lib/academy/watch-steps';
import type { ParsedWorkout } from '@/lib/ai/types';
import type { EffortReport, Lap } from '@/lib/academy/segments';
import type { VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr } from '@/lib/utils';
import type { RulesOn } from './score-rules';
import type { ExecutionVerdict } from './verdict';

/**
 * `score_one_truth`: one run has one score. The feed is the reader that knows the most of a run (its day and its match, a race staff
 * wrote, the pack it was run with, the other recording of it), so the other readers take its answer: the opened run, the lists,
 * the academy's week. Only for the runs the switch covers (./score-rules.ts); each reader keeps its own answer for the rest, and
 * where the feed has none.
 */
export interface GradedRun { verdict: ExecutionVerdict; planned: ParsedWorkout; lane: number; laneSource: string; efforts: EffortReport | null; laps: Lap[]; watched?: WatchStepReport | null; paceSec?: number; ownPlan?: boolean }

/** Throws when anything could not be read (`Inside`), so a run never gets another score for it, and the next read tries again. No viewer is asked: each of them has already decided who may see. */
export async function oneTruthOf(
  db: ReturnType<typeof createServerClient>,
  rows: VerdictActivityRow[],
  rulesOn: RulesOn,
  opts: { readOnly?: boolean; copies?: Map<string, string> } = {},
): Promise<Map<string, GradedRun>> {
  const every = new Map<string, GradedRun>();
  const covered = rows.filter((r) => rulesOn(activityLocalDateStr(r.start_time)).oneTruth);
  if (!covered.length) return every;
  // Asked for here: the feed's loader reads ./resolve.ts, which asks this file.
  const { loadFeedPlanVerdicts } = await import('@/lib/feed/plan-verdicts');
  await loadFeedPlanVerdicts(db, covered, { athleteId: null, isStaff: true }, undefined, opts.copies, false, undefined, { every, readOnly: opts.readOnly });
  return every;
}
