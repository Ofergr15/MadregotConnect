import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

/**
 * Where a club workout waits for the runner (the owner's rule, 2.1.2027): the 2 km to the stairs, and the last stride before the main set,
 * end at the lap button. Until it is pressed the watch does not go on, so the next set never begins by itself.
 *
 * The plan is stored as the coach wrote it ("2 ק״מ", "3 × 20 שנ׳ מתגברת"), so its km, its score and its screens stay. `markWaits` says
 * where, only while the club's workout is on its way to a watch (lib/plans/watch-paces), and `asOnWatch` builds the steps the watch gets.
 */
const STAIRS_M = 2000;
const STRIDE = /מתגבר|הגבר(?:ה|ות)|\bstrides?\b/i;

const isRepeat = (s: WorkoutStep | undefined): boolean => !!(s?.repeatCount && s.repeatSteps?.length);

function isStrides(s: WorkoutStep): boolean {
  const first = s.repeatSteps?.[0];
  return isRepeat(s) && first!.durationType === 'time' && !!first!.durationValue && first!.durationValue <= 60 && STRIDE.test(first!.notes ?? '');
}

/** A set, and not a rest or the easy part that ends the workout. */
function isSet(s: WorkoutStep | undefined, last: boolean): boolean {
  if (!s || (s.type !== 'interval' && s.type !== 'active')) return false;
  if (isRepeat(s) || s.type === 'interval') return true;
  const long = s.durationType === 'distance' ? 3000 : s.durationType === 'time' ? 1200 : Infinity;
  return !last || (s.durationValue ?? 0) > long;
}

function marked(w: ParsedWorkout): ParsedWorkout {
  const steps = w.steps ?? [];
  const at = steps.map((s, i) => (i === 0
    ? steps.length > 1 && (w.partIndex ?? 1) === 1 && !isRepeat(s) && s.type !== 'interval' && s.durationType === 'distance' && s.durationValue === STAIRS_M
    : isStrides(s) && isSet(steps[i + 1], i + 2 === steps.length)));
  return at.some(Boolean) ? { ...w, steps: steps.map((s, i) => (at[i] ? { ...s, waits: true as const } : s)) } : w;
}
export const markWaits = (workouts: ParsedWorkout[]): ParsedWorkout[] => workouts.map(marked);

const plain = (s: WorkoutStep): WorkoutStep => { const { waits: _waits, ...rest } = s; return rest; };
const amount = (s: WorkoutStep): string => {
  const v = s.durationValue ?? 0;
  if (s.durationType === 'distance') return v >= 1000 ? `${+(v / 1000).toFixed(2)} ק״מ` : `${v} מ׳`;
  return v % 60 ? `${v} שנ׳` : `${v / 60} דק׳`;
};
function open(s: WorkoutStep, until: string): WorkoutStep {
  const { durationValue: _v, durationMaxValue: _m, ...rest } = plain(s);
  return { ...rest, durationType: 'open', until };
}

/**
 * The steps as a watch gets them. The last stride is taken out of its repeat, and the walk after it is the runner's own until the press:
 * a counted one would begin the next set by itself. `earlier`: in the steps a workout was sent with before this rule.
 */
export function asOnWatch<T extends { steps: WorkoutStep[] }>(w: T, earlier = false): T {
  if (!w.steps?.some((s) => s.waits)) return w;
  if (earlier) return { ...w, steps: w.steps.map(plain) };
  return { ...w, steps: w.steps.flatMap((s): WorkoutStep[] => {
    if (!s.waits) return [s];
    if (!isRepeat(s)) return [open(s, `${amount(s)}, עד לחיצה`)];
    const [stride, ...after] = s.repeatSteps!;
    const walk = after.map((a) => a.notes?.trim()).find(Boolean);
    const before = s.repeatCount! - 1;
    return [
      ...(before > 1 ? [{ ...plain(s), repeatCount: before }] : before === 1 ? s.repeatSteps! : []),
      open(stride, `${amount(stride)}${walk ? `, ואז ${walk}` : ''} עד לחיצה`),
    ];
  }) };
}
