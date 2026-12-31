/**
 * What a club runner's month needs for the plan and the run side by side (item 151, switch `native_month_plan_vs_run`):
 * the planned time and pace of a day's workout, and the time and pace of its run. The names are the week board's
 * (lib/academy/week-board.ts), so the app reads both the same way. Every field is optional: what is not known, was only
 * estimated, or may not be shown to this viewer is absent, and nothing says why.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { mayActFor, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { readHiddenStats } from '@/lib/activities/hidden-stats';
import { runPrivateFromCaller } from '@/lib/feed/private-run';
import { boardRow } from '@/lib/academy/board';
import type { ActualActivity, WorkoutAdherence } from '@/lib/academy/adherence';
import type { GradedWeek } from './graded-weeks-server';

export type NumbersViewer = Pick<VerifiedCaller, 'isSuperUser' | 'isStaff' | 'athleteId'>;

/** On a planned day's cell, and on each of its `sameDay` cells. Seconds, and sec/km. */
export interface SessionNumbers {
  plannedSec?: number;
  /** Both ends, only of a time the coach wrote as a range. */
  plannedMinSec?: number;
  plannedMaxSec?: number;
  /** The one pace that every work step asks for: its middle, and its two ends (min = the faster) when it is wider than one pace. */
  plannedPace?: number;
  plannedPaceMin?: number;
  plannedPaceMax?: number;
  actualSec?: number;
  /** Only of a workout that is one pace from end to end: a run's average is never set beside the pace of its intervals. */
  actualPace?: number;
}

/** On a run of the day. `pace` is its average, as its own page has it. */
export interface RunNumbers { durationSec?: number; pace?: number }

/** What this viewer may be told of a run, by the rules of the run's page (api/activities/details). */
export type RunShown = 'all' | 'noPace' | 'nothing';

/**
 * The page's own checks: the runner and staff are told everything; for anyone else a run marked "רק אני" is not there, and a pace the
 * runner hid is withheld (a mark that was not read counts as hidden). A run that was not asked about: nothing.
 */
export async function runsShown(db: SupabaseClient, viewer: NumbersViewer, athleteId: string, ids: string[]): Promise<(id: string) => RunShown> {
  if (mayActFor(viewer, athleteId)) return () => 'all';
  const known = new Map(await Promise.all([...new Set(ids)].map(async (id): Promise<[string, RunShown]> => {
    const [gone, hidden] = await Promise.all([runPrivateFromCaller(db, viewer, id, athleteId), readHiddenStats(db, id, { closePaceOnFailure: true })]);
    return [id, gone ? 'nothing' : hidden.has('pace') ? 'noPace' : 'all'];
  })));
  return (id) => known.get(id) ?? 'nothing';
}

const whole = (n: number | null | undefined): number | null => (n != null && Number.isFinite(n) && n > 0 ? Math.round(n) : null);

export function runNumbers(run: Pick<ActualActivity, 'id' | 'duration' | 'movingDuration' | 'averagePace'>, shown: (id: string) => RunShown): RunNumbers {
  const may = shown(run.id);
  const sec = may === 'nothing' ? null : whole(run.movingDuration ?? run.duration);
  const pace = may === 'all' ? whole(run.averagePace) : null;
  return { ...(sec ? { durationSec: sec } : {}), ...(pace ? { pace } : {}) };
}

/** `week`: the graded week the workout is of. In one where nobody knows whose pack's paces they are, nothing of the plan is said. */
export function sessionNumbers(w: WorkoutAdherence, week: Pick<GradedWeek, 'noGrade' | 'onePace'>, today: string, shown: (id: string) => RunShown): SessionNumbers {
  const out: SessionNumbers = {};
  const onePace = !week.noGrade && !!w.planned.workoutKey && !!week.onePace?.has(w.planned.workoutKey);
  if (!week.noGrade && !w.duration.estimated) {
    const row = boardRow(w, today, null, { optional: !!w.planned.optional });
    const sec = whole(row.plannedSec), low = whole(row.plannedMinSec), high = whole(row.plannedMaxSec);
    if (sec) out.plannedSec = sec;
    if (low && high) { out.plannedMinSec = low; out.plannedMaxSec = high; }
  }
  const fast = whole(w.pace.plannedMin), slow = whole(w.pace.plannedMax);
  if (onePace && fast && slow) {
    out.plannedPace = Math.round((fast + slow) / 2);
    if (fast < slow) { out.plannedPaceMin = fast; out.plannedPaceMax = slow; }
  }
  if (!w.completed || !w.actual || w.notJudged) return out;
  const may = shown(w.actual.id);
  const ran = may === 'nothing' ? null : whole(w.duration.actual);
  if (ran) out.actualSec = ran;
  const { comparedMin, comparedMax, plannedMin, plannedMax } = w.pace;
  const pace = may === 'all' && onePace && comparedMin != null && comparedMin === plannedMin && comparedMax === plannedMax ? whole(w.pace.actual) : null;
  if (pace) out.actualPace = pace;
  return out;
}
