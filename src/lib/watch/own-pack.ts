import type { GroupPace, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { watchStepText } from '@/lib/garmin/converter';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import type { EarlierWords } from '@/lib/garmin/watch-text';
import { asOnWatch } from '@/lib/plans/lap-waits';
import { samePace } from '@/lib/plans/group-pace-text';
import type { PaceGroupKey } from '@/lib/plans/pace-group';

/**
 * A STEP OF THE CLUB'S WEEK SHOWS EVERY PACK'S PACE ("4:15 (4:25) ((4:35))"), so a coach who corrects one pack's pace
 * changes the text of all three. To ask whether what ONE runner was sent is still right, today's workout is set in the
 * other packs' paces as they were in what was sent; the runner's own pace stays today's. Everything else (the note, the
 * distance, the target) stays today's too, so an edit of any of those is still seen. Pure.
 */
interface SentStep { description?: string; workoutSteps?: SentStep[] }

const PACE = String.raw`\d{1,2}:\d{2}(?:\s*[-–—]\s*\d{1,2}:\d{2})?`;
/** The start of a step's text, as `groupPaceText` prints it. */
const THREE = new RegExp(String.raw`^(${PACE}) \((${PACE})\) \(\((${PACE})\)\)(?=\s|$)`);
const ANY = new RegExp(String.raw`(?<![\d:])${PACE}(?![\d:])`, 'g');
const PLACE: Record<PaceGroupKey, 0 | 1 | 2> = { group1: 0, group2: 1, group3: 2 };

function paceOf(text: string): GroupPace {
  const [min, max = min] = [...text.matchAll(/(\d+):(\d+)/g)].map(([, m, s]) => +m * 60 + +s).sort((a, b) => a - b);
  return { min, max };
}

/**
 * Of a text without the three: is `mine` the only pace in it. With another beside it nothing tells which was the runner's
 * ("4:10 ואז 4:05", sent as the coach's note alone). Under 2:30 or over 10:00 is a time, as in the converter: a rest.
 */
function saysOnly(text: string, mine: GroupPace): boolean {
  const paces = (text.match(ANY) ?? []).map(paceOf).filter((p) => p.max >= 150 && p.min <= 600);
  return paces.length > 0 && paces.every((p) => samePace(p, mine));
}

function setStep(step: WorkoutStep, sent: SentStep | undefined, pack: PaceGroupKey, profile: StoredPaceProfile, words?: EarlierWords): WorkoutStep {
  if (step.repeatSteps) return { ...step, repeatSteps: step.repeatSteps.map((s, i) => setStep(s, sent?.workoutSteps?.[i], pack, profile, words)) };
  const min = step.targetPaceMinPerKm, was = sent?.description;
  if (!min || !was) return step;
  const mine: GroupPace = { min, max: step.targetPaceMaxPerKm ?? min };
  const three = THREE.exec(was);
  if (!three && !saysOnly(was, mine)) return step;
  // One pace alone: the three ran it the same then, or not every pack had one there.
  const paces = (three ? three.slice(1, 4).map(paceOf) : [mine, mine, mine]) as [GroupPace, GroupPace, GroupPace];
  paces[PLACE[pack]] = mine;
  const alone = three ? [] : [{ ...step, groupPaces: undefined }];
  const same = [{ ...step, groupPaces: paces }, ...alone].find((s) => watchStepText(s, profile, words) === was);
  return same ?? step;
}

/** `workout` as this pack would be sent it now, with the other packs' paces of `sent` (a delivery's workout_data). */
export function withSentPacks(workout: ParsedWorkout, sent: unknown, pack: PaceGroupKey, profile: StoredPaceProfile, words?: EarlierWords): ParsedWorkout {
  const steps = (sent as { workoutSegments?: Array<{ workoutSteps?: SentStep[] }> } | null)?.workoutSegments?.[0]?.workoutSteps;
  if (!Array.isArray(steps)) return workout;
  const own = asOnWatch(workout, !!words);
  return { ...own, steps: own.steps.map((s, i) => setStep(s, steps[i], pack, profile, words)) };
}
