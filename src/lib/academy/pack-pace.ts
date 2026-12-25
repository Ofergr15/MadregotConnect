import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { stripPaceText } from './book-steps';
import type { WorkoutAdherenceRow } from './report';

/**
 * A club session without its pack's paces, for when nobody knows whose they are: the packs' goals don't say which
 * is pack 1, 2 or 3, or could not be read. The session itself (how far, how many times) stays.
 */

/** The step without the pack's pace, in its fields or in its note. A step that names only a zone keeps it. */
export function withoutPackPace(step: WorkoutStep): WorkoutStep {
  const { targetPaceMinPerKm, targetPaceMaxPerKm, group2Pace, group3Pace, ...rest } = step;
  void group2Pace; void group3Pace;
  const out: WorkoutStep = { ...rest, notes: stripPaceText(step.notes) };
  if (targetPaceMinPerKm || targetPaceMaxPerKm) {
    out.targetType = 'no_target';
    delete out.targetZone;
  }
  if (step.repeatSteps) out.repeatSteps = step.repeatSteps.map(withoutPackPace);
  return out;
}

export function workoutWithoutPackPaces(w: ParsedWorkout): ParsedWorkout {
  return { ...w, name: stripPaceText(w.name) ?? w.name, description: stripPaceText(w.description), steps: (w.steps ?? []).map(withoutPackPace) };
}

/** A graded row the same way: no planned pace and nothing measured against one. What was run stays. */
export function rowWithoutPackPaces(row: WorkoutAdherenceRow): WorkoutAdherenceRow {
  return {
    ...row,
    name: stripPaceText(row.name) ?? row.name,
    pace: { ...row.pace, plannedMin: null, plannedMax: null, comparedMin: null, comparedMax: null },
    workPace: null,
    ...(row.detail ? { detail: { ...row.detail, workout: workoutWithoutPackPaces(row.detail.workout), verdict: null, efforts: null } } : {}),
  };
}
