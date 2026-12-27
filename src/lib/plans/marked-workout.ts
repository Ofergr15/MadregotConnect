import type { ParsedWorkout } from '@/lib/ai/types';
import { isQualityWorkout } from './session-summary';

/**
 * `ParsedWorkout.important`: THE coach's mark on one workout, "אימון חשוב" in the plan entry (Ofer, 25.12). One switch for
 * two reasons, a workout run together and one the staff want to hear about. By it, and by nothing else, go: the question after
 * the run (item 159), the staff's summary, its page and its push (161), and later the runner's summary and the coach's insights (160).
 *
 * true = marked, false = the coach said no, not there = nobody chose, or it was saved by a page that doesn't know the
 * field. Only `true` counts, so an old week has no question and no summary. It says nothing about the workout itself: it is in
 * no watch workout and in no message to a runner about a changed week. It is part of the week's version
 * (lib/plan-builder/week-version.ts), so a page that was open before another coach marked the workout can't undo that unasked.
 * Safe for a page in the browser; what the server keeps on a save is ./carry-mark.ts.
 */
type Marked = { important?: unknown } | null | undefined;
/** Is this workout marked? The one answer for everybody who asks. */
export const isMarkedWorkout = (w: Marked): boolean => w?.important === true;
/** Did somebody who knows the mark choose? */
export const markChosen = (w: Marked): w is { important: boolean } => typeof w?.important === 'boolean';

const STRENGTH_RE = /כוח(?![א-ת])|strength|\bgym\b|\bcore\b/i;
/**
 * What an EDITOR sets on a NEW workout, for the coach to change: on for intervals, tempo or race pace, fartlek and a
 * progressive run, and for one the editor knows is run together (`together`; the plan itself does not say it); off for easy,
 * long, rest and strength. Nothing that sends may use it: an old week without marks asks nobody.
 */
export function presetMark(workout: ParsedWorkout, o: { together?: boolean } = {}): boolean {
  if (o.together) return true;
  if (!workout.steps?.length || workout.partKind === 'warmup' || workout.partKind === 'cooldown') return false;
  return !STRENGTH_RE.test(workout.name || '') && isQualityWorkout(workout);
}
