import type { ParsedWorkout } from '@/lib/ai/types';
import { convertToGarminWorkout } from '@/lib/garmin/converter';
import { markWaits } from '@/lib/plans/lap-waits';
import type { GarminWorkout, GarminWorkoutStep } from '@/lib/garmin/types';
import { serializeWatchWorkout, WATCH_WORKOUT_SCHEMA, type WatchStepV1, type WatchWorkoutV1 } from '@/lib/watch/serialize';

// The steps of a workout and nothing else: how many, of what kind, how long. No pace, name or word, so that a workout on the watch
// can be set beside the packs' copies of the week. Both sides are read by one reader, off what a send really builds.

const garminStep = (s: GarminWorkoutStep): unknown => (s.type === 'RepeatGroupDTO'
  ? [Number(s.numberOfIterations ?? s.endConditionValue) || 1, (s.workoutSteps ?? []).map(garminStep)]
  : [s.stepType?.stepTypeKey ?? null, s.endCondition?.conditionTypeKey ?? null, Number(s.endConditionValue) || 0]);

const appleStep = (s: WatchStepV1 | null): unknown => {
  if (!s) return null;
  const g = s.goal;
  return [g.type, g.type === 'distance' ? g.meters : g.type === 'time' ? g.seconds : 0];
};

/** What `workout_deliveries.workout_data` holds. Null = no workout that can be read. */
export function bonesOfDelivery(raw: unknown): string | null {
  const apple = raw as WatchWorkoutV1 | null;
  if (apple?.schema === WATCH_WORKOUT_SCHEMA) {
    const blocks = (apple.blocks ?? []).map((b) => [b.iterations, b.steps.map((s) => [s.purpose, appleStep(s)])]);
    return JSON.stringify([appleStep(apple.warmup), blocks, appleStep(apple.cooldown)]);
  }
  const steps = (raw as Partial<GarminWorkout> | null)?.workoutSegments?.flatMap((x) => x.workoutSteps ?? []);
  return steps?.length ? JSON.stringify(steps.map(garminStep)) : null;
}

/** The same of a workout of the week, as each kind of watch gets it: with the lap button's waits, and as it was sent before there were any. */
export function bonesOfWorkout(w: ParsedWorkout): string[] {
  return [...markWaits([w]), w].flatMap((x) => [convertToGarminWorkout(x, {}, { paceTarget: false }), serializeWatchWorkout(x)]).map(bonesOfDelivery).filter((b): b is string => b !== null);
}
