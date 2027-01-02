/**
 * One pack's runs of one day, each with what its watch recorded of the workout: the steps it was asked for and the laps that were run.
 * The app reads every run by the same rules as the run page (RunJudge) and draws the whole pack from them, so nothing is concluded here
 * and the two cannot disagree. Contract: docs/native-contracts/coach-pack-runs.md.
 *
 * Reads what is stored only: nothing is asked of Garmin, no lane is written. A read that fails throws; it is never "nobody ran".
 * No names, no heart rate and no notes: the app has the names from the roster, and nobody needs the rest for this picture.
 */
import { inScope } from '@/lib/academy/staff-scope';
import type { WatchStepVerdict } from '@/lib/academy/watch-steps';
import { loadFeedPlanVerdicts, type VerdictActivityRow } from '@/lib/feed/plan-verdicts';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import type { GradedRun } from '@/lib/plan-execution/one-truth';
import { PR_RUN_TYPES } from '@/lib/prs/pr-buckets';
import { fetchAllRows } from '@/lib/supabase/paginate';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr } from '@/lib/utils';
import { isRosterMember, readAthletes } from './roster-server';

type Db = ReturnType<typeof createServerClient>;

export type PackRunStep = Pick<WatchStepVerdict,
  'index' | 'type' | 'graded' | 'plannedPaceMin' | 'plannedPaceMax' | 'plannedDistanceM' | 'plannedDurationSec' | 'plannedRepeats' | 'actualPace'>;
export interface PackRunLap { distance: number; duration: number; wktStepIndex: number | null }
export interface PackRun {
  athleteId: string;
  activityId: string;
  startTime: string;
  distanceM: number;
  durationSec: number;
  /** The workout this run was read against. */
  workoutName: string;
  /** Graded against a week of the runner's own, not the club's. */
  ownPlan: boolean;
  /** Seconds beside the target that still count, for this runner. */
  paceSec: number | null;
  /** Empty = the watch did not say which part each lap was, and nothing may be concluded from the run. */
  steps: PackRunStep[];
  laps: PackRunLap[];
}
export interface PackRunsPayload { date: string; pack: string; runs: PackRun[] }

const step = (s: WatchStepVerdict): PackRunStep => ({
  index: s.index, type: s.type, graded: s.graded, plannedPaceMin: s.plannedPaceMin, plannedPaceMax: s.plannedPaceMax,
  plannedDistanceM: s.plannedDistanceM, plannedDurationSec: s.plannedDurationSec, plannedRepeats: s.plannedRepeats, actualPace: s.actualPace,
});

interface Found { row: VerdictActivityRow; graded: GradedRun; laps: ReturnType<typeof normalizeStoredLaps>; marked: boolean }

/** `marked`: by this recording's own laps. A dropped copy is graded as the kept one, but which part each lap was is only in the laps it has. */
function found(row: VerdictActivityRow, graded: GradedRun): Found {
  const laps = normalizeStoredLaps(row.laps);
  return { row, graded, laps, marked: !!graded.watched?.steps.length && laps.some((l) => l.wktStepIndex != null) };
}

/** The run that was the workout: one the watch knows the parts of comes first, then the longest. */
const better = (a: Found, b: Found) => (a.marked !== b.marked ? a.marked : (Number(a.row.distance) || 0) > (Number(b.row.distance) || 0));

/** `scope`: `staffAthleteScope`; whoever is outside it is not read at all. */
export async function loadPackRuns(db: Db, opts: { pack: string; date: string; scope: Set<string> | null }): Promise<PackRunsPayload> {
  const { rows: athletes } = await readAthletes(db);
  const ids = inScope(athletes.filter((a) => isRosterMember(a) && a.group_id === opts.pack), opts.scope, (a) => a.id).map((a) => a.id);
  const empty = { date: opts.date, pack: opts.pack, runs: [] };
  if (!ids.length) return empty;
  // start_time holds the runner's own clock, so its date part is their day.
  const rows = await fetchAllRows<VerdictActivityRow>((from, to) => db.from('athlete_activities')
    .select('id, athlete_id, activity_type, start_time, distance, duration, moving_duration, average_pace, laps')
    .in('athlete_id', ids).in('activity_type', PR_RUN_TYPES)
    .gte('start_time', `${opts.date}T00:00:00Z`).lt('start_time', `${addDaysToDateStr(opts.date, 1)}T00:00:00Z`)
    .order('start_time').order('id').range(from, to) as unknown as PromiseLike<{ data: VerdictActivityRow[] | null; error: unknown }>);
  if (!rows.length) return empty;

  const every = new Map<string, GradedRun>();
  await loadFeedPlanVerdicts(db, rows, { athleteId: null, isStaff: true }, undefined, undefined, true, undefined, { every, readOnly: true });
  const best = new Map<string, Found>();
  for (const row of rows) {
    const graded = every.get(row.id);
    if (!graded) continue;
    const mine = found(row, graded), other = best.get(row.athlete_id);
    if (!other || better(mine, other)) best.set(row.athlete_id, mine);
  }
  return {
    ...empty,
    runs: [...best.values()].map(({ row, graded, laps, marked }) => ({
      athleteId: row.athlete_id, activityId: row.id, startTime: row.start_time,
      distanceM: Number(row.distance) || 0, durationSec: Number(row.duration) || 0,
      workoutName: graded.planned.name, ownPlan: !!graded.ownPlan, paceSec: graded.paceSec ?? null,
      steps: marked ? graded.watched!.steps.map(step) : [],
      laps: marked ? laps.map((l) => ({ distance: l.distance, duration: l.duration, wktStepIndex: l.wktStepIndex ?? null })) : [],
    })),
  };
}
