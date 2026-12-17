import { describe, it, expect } from 'vitest';
import type { WorkoutStep } from '@/lib/ai/types';
import {
  locate, dropEmptyRepeats, updateStep, durationNudge, chartSeconds, chartIntensity,
  type DraftStep,
} from '@/lib/plans/step-tree';

const step = (id: string, extra: Partial<DraftStep> = {}): DraftStep => ({
  _id: id, order: 1, type: 'active', durationType: 'time', durationValue: 600, targetType: 'no_target', ...extra,
});

const tree = (): DraftStep[] => [
  step('a'),
  step('rep', { type: 'interval', repeatCount: 3, repeatSteps: [step('r1'), step('r2')] }),
];

describe('locate', () => {
  it('finds a top-level step, a sub-step (with its parent) and nothing for an unknown id', () => {
    const t = tree();
    expect(locate(t, 'a')).toEqual({ list: t, index: 0 });
    const sub = locate(t, 'r2');
    expect(sub?.index).toBe(1);
    expect(sub?.parent?._id).toBe('rep');
    expect(sub?.list).toBe(t[1].repeatSteps);
    expect(locate(t, 'nope')).toBeNull();
  });
});

describe('dropEmptyRepeats', () => {
  it('removes a repeat with no sub-steps and keeps plain steps and filled repeats', () => {
    const t = [step('a'), step('empty', { repeatSteps: [] }), ...tree().slice(1)];
    expect(dropEmptyRepeats(t).map((s) => s._id)).toEqual(['a', 'rep']);
  });
});

describe('updateStep', () => {
  it('patches a nested step on a copy and leaves the input alone', () => {
    const t = tree();
    const out = updateStep(t, 'r1', (s) => ({ ...s, durationValue: 45 }));
    expect(out[1].repeatSteps![0].durationValue).toBe(45);
    expect(t[1].repeatSteps![0].durationValue).toBe(600);
  });
  it('is a no-op copy for an unknown id', () => {
    const t = tree();
    expect(updateStep(t, 'nope', (s) => ({ ...s, order: 99 }))).toEqual(t);
  });
});

describe('durationNudge', () => {
  it('distance: 100 m per press in km, finer under 1 km in metres', () => {
    expect(durationNudge({ durationType: 'distance', durationValue: 5000 }, 'km')).toBe(100);
    expect(durationNudge({ durationType: 'distance', durationValue: 400 }, 'm')).toBe(50);
    expect(durationNudge({ durationType: 'distance', durationValue: 2000 }, 'm')).toBe(100);
  });
  it('time: 5 s in seconds or under a minute, then 15 s, then a minute', () => {
    expect(durationNudge({ durationType: 'time', durationValue: 900 }, 'sec')).toBe(5);
    expect(durationNudge({ durationType: 'time', durationValue: 45 }, 'min')).toBe(5);
    expect(durationNudge({ durationType: 'time', durationValue: 300 }, 'min')).toBe(15);
    expect(durationNudge({ durationType: 'time', durationValue: 1200 }, 'min')).toBe(60);
  });
});

describe('chartSeconds', () => {
  const s = (p: Partial<WorkoutStep>): WorkoutStep =>
    ({ order: 1, type: 'active', durationType: 'open', targetType: 'no_target', ...p });
  it('uses a timed step as is, with a 60 s fallback', () => {
    expect(chartSeconds(s({ durationType: 'time', durationValue: 90 }))).toBe(90);
    expect(chartSeconds(s({ durationType: 'time' }))).toBe(60);
  });
  it('prices distance at the step pace, else the default for its type', () => {
    expect(chartSeconds(s({ durationType: 'distance', durationValue: 1000, targetPaceMinPerKm: 240 }))).toBe(240);
    expect(chartSeconds(s({ durationType: 'distance', durationValue: 1000, type: 'interval' }))).toBe(230);
  });
  it('guesses a lap-press step: a minute for rest/recovery, two otherwise', () => {
    expect(chartSeconds(s({ type: 'rest' }))).toBe(60);
    expect(chartSeconds(s({ type: 'recovery' }))).toBe(60);
    expect(chartSeconds(s({ type: 'active' }))).toBe(120);
  });
});

describe('chartIntensity', () => {
  const s = (p: Partial<WorkoutStep>): WorkoutStep =>
    ({ order: 1, type: 'active', durationType: 'time', durationValue: 60, targetType: 'no_target', ...p });
  it('sits rests low and recoveries a little higher', () => {
    expect(chartIntensity(s({ type: 'rest' }))).toBe(0.16);
    expect(chartIntensity(s({ type: 'recovery' }))).toBe(0.28);
  });
  it('without a pace: tall interval, mid warm-up, default otherwise', () => {
    expect(chartIntensity(s({ type: 'interval' }))).toBe(0.92);
    expect(chartIntensity(s({ type: 'warmup' }))).toBe(0.4);
    expect(chartIntensity(s({}))).toBe(0.55);
  });
  it('with a pace: faster is taller and always stays within 0.25..1', () => {
    expect(chartIntensity(s({ targetPaceMinPerKm: 200 }))).toBe(1);
    expect(chartIntensity(s({ targetPaceMinPerKm: 150 }))).toBe(1);
    expect(chartIntensity(s({ targetPaceMinPerKm: 380 }))).toBe(0.25);
    expect(chartIntensity(s({ targetPaceMinPerKm: 600 }))).toBe(0.25);
    expect(chartIntensity(s({ targetPaceMinPerKm: 240 }))).toBeGreaterThan(chartIntensity(s({ targetPaceMinPerKm: 300 })));
  });
});
