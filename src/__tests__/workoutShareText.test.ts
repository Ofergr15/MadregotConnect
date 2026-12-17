import { describe, it, expect } from 'vitest';
import { workoutToShareText, shareTextForDay } from '@/lib/workout-share';
import type { GroupedWeeklyPlans, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

// Synthetic data only.
const step = (over: Partial<WorkoutStep>): WorkoutStep => ({
  order: 0,
  type: 'interval',
  durationType: 'distance',
  durationValue: 1000,
  targetType: 'no_target',
  ...over,
});
const pace = (sec: number): Partial<WorkoutStep> => ({ targetType: 'pace', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec });
const workout = (steps: WorkoutStep[], over: Partial<ParsedWorkout> = {}): ParsedWorkout =>
  ({ dayOfWeek: 2, name: 'x', steps, ...over }) as ParsedWorkout;
const plan = (workouts: ParsedWorkout[]) => ({ workouts }) as GroupedWeeklyPlans['group1'];

describe('workoutToShareText', () => {
  it('renders distance and time durations', () => {
    const w = workout([
      step({ durationValue: 6000, ...pace(255) }),
      step({ durationType: 'time', durationValue: 120, ...pace(205) }),
      step({ durationType: 'time', durationValue: 90, type: 'rest' }),
      step({ durationValue: 400, type: 'recovery' }),
    ]);
    expect(workoutToShareText(w)).toBe('6km @ 4:15\n2min @ 3:25\n1min 30sec recovery\n400m recovery');
  });

  it('zips the three groups into plain / (single) / ((double)) notation', () => {
    const mk = (s: number) => workout([step({ durationValue: 6000, ...pace(s) })]);
    expect(workoutToShareText(mk(255), mk(264), mk(276))).toBe('6km @ 4:15 (4:24) ((4:36))');
  });

  it('collapses identical group paces to one token', () => {
    const w = workout([step({ durationValue: 2000, ...pace(300) })]);
    expect(workoutToShareText(w, w, w)).toBe('2km @ 5:00');
  });

  it('prints a repeat block with its sub-steps', () => {
    const w = workout([
      step({ repeatCount: 5, repeatSteps: [step({ durationType: 'time', durationValue: 45, notes: 'uphill' }), step({ type: 'rest', durationType: 'time', durationValue: 60 })] }),
    ]);
    expect(workoutToShareText(w)).toBe('5×\n45sec @ uphill\n1min recovery');
  });

  it('prints a bare warm-up as its label and free text without a dangling @', () => {
    const w = workout([
      step({ type: 'warmup', durationType: 'open', durationValue: undefined }),
      step({ type: 'active', durationType: 'open', durationValue: undefined, notes: '70 דק׳ קל' }),
    ]);
    expect(workoutToShareText(w)).toBe('Warm-up\n70 דק׳ קל');
  });

  it('does not repeat a pace that is already in the notes', () => {
    const w = workout([step({ durationValue: 3000, notes: '4:30' })]);
    expect(workoutToShareText(w)).toBe('3km');
  });
});

describe('shareTextForDay', () => {
  const grouped = (g1: ParsedWorkout[], g2: ParsedWorkout[] = g1, g3: ParsedWorkout[] = g1): GroupedWeeklyPlans => ({
    group1: plan(g1),
    group2: plan(g2),
    group3: plan(g3),
  });

  it('returns null for a day with no workout', () => {
    expect(shareTextForDay(grouped([workout([step({})], { dayOfWeek: 1 })]), 4)).toBeNull();
    expect(shareTextForDay(grouped([workout([])]), 2)).toBeNull();
  });

  it('adds no heading for a single-session day', () => {
    expect(shareTextForDay(grouped([workout([step({})])]), 2)).toBe('1km');
  });

  it('shares every session of a two-a-day with headings', () => {
    const g = grouped([
      workout([step({ durationValue: 5000 })], { partKind: 'morning', workoutKey: 'a' }),
      workout([step({ durationValue: 3000 })], { partKind: 'evening', workoutKey: 'b', optional: true }),
    ]);
    expect(shareTextForDay(g, 2)).toBe('בוקר:\n5km\n\nערב (אופציה):\n3km');
  });

  it('pairs group paces by workoutKey, not position', () => {
    const morning = (s: number) => workout([step({ durationValue: 5000, ...pace(s) })], { partKind: 'morning', workoutKey: 'a' });
    const evening = workout([step({ durationValue: 3000, ...pace(240) })], { partKind: 'evening', workoutKey: 'b' });
    // group 2 only has the morning session
    const g = grouped([morning(250), evening], [morning(260)], [morning(270)]);
    expect(shareTextForDay(g, 2)).toBe('בוקר:\n5km @ 4:10 (4:20) ((4:30))\n\nערב:\n3km @ 4:00');
  });
});
