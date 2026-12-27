// Item 134: a day the coach wrote as a range ("8–13 ק״מ") is met anywhere inside it, short below its low end and
// over above its top, with 3% for the GPS. One number, and a range that is only our estimate, keep their ±15%.
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/academy/settings-server', () => ({ loadAcademySettings: async () => ({}) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));

import { assessWorkout, buildPlannedWorkout } from '@/lib/academy/adherence';
import { amountVerdict } from '@/lib/academy/pace-verdict';
import { plannedFacts } from '@/lib/feed/plan-verdicts';
import { dayStatus, planDays } from '@/lib/packs/leader-status';
import { buildVerdict, toExecutionSummary } from '@/lib/plan-execution/verdict';
import { againstRange, writtenKmRange } from '@/lib/plans/plan-range';
import { buildWeekBreakdown } from '@/lib/plans/workout-parsing';
import { nextWeekKm } from '@/lib/week-story/server';
import type { ParsedWorkout } from '@/lib/ai/types';

const DAY = '2026-12-24';
const step = (o: object = {}) => ({ stepOrder: 1, type: 'active', durationType: 'open', targetType: 'no_target', ...o });
const day = (o: object = {}) => ({ dayOfWeek: 4, name: 'קל', distanceMinKm: 8, distanceMaxKm: 13, steps: [step()], ...o }) as unknown as ParsedWorkout;
const ran = (km: number, paceSec = 330) => ({ id: 'a', date: DAY, distance: km * 1000, duration: km * paceSec, movingDuration: km * paceSec, averagePace: paceSec });
const graded = (w: ParsedWorkout, km: number, paceSec?: number) => assessWorkout(buildPlannedWorkout(w, DAY), ran(km, paceSec));
const verdict = (w: ParsedWorkout, km: number, paceSec?: number) => buildVerdict({ activityId: 'a', athleteId: 'x', adherence: graded(w, km, paceSec), segments: null });

describe('8–13 km', () => {
  it.each([
    [10.1, 'on_target', 'on_target', 'on', 'done'], [8, 'on_target', 'on_target', 'on', 'done'], [13, 'on_target', 'on_target', 'on', 'done'],
    [7, 'under', 'too_short', 'less', 'partial'], [14, 'over', 'too_long', 'more', 'done'],
  ] as const)('%s km: the week, the run, the sheet and the pack leader agree', (km, status, direction, amount, leader) => {
    expect(graded(day(), km).distance).toMatchObject({ status, plannedMin: 8000, plannedMax: 13000, written: true });
    const v = verdict(day(), km);
    expect(v.direction).toBe(direction);
    const metric = v.metrics.find((m) => m.key === 'distance')!;
    expect(metric).toMatchObject({ status, plannedMin: 8000, plannedMax: 13000, written: true });
    expect(metric.deviation === 0).toBe(status === 'on_target');
    if (status === 'on_target') expect(v.score).toBe(100); else expect(v.score).toBeLessThan(100);
    expect(toExecutionSummary(v).direction).toBe(direction);
    expect(amountVerdict(km * 1000, 8000, 13000, 0.15, true)?.kind).toBe(amount);
    expect(dayStatus(planDays('2026-12-20', [day()])[4].asked, DAY, '2026-12-25', [ran(km)])).toBe(leader);
  });

  it('3% at each end is the GPS, more is not', () => {
    expect([7750, 7770, 13380, 13400].map((m) => againstRange(m, 8000, 13000))).toEqual(['under', 'on_target', 'on_target', 'over']);
  });

  it('the feed answer has both ends, and the one number it always had', () => {
    expect(plannedFacts(day())).toMatchObject({ plannedKm: 10.5, plannedKmMin: 8, plannedKmMax: 13 });
  });

  it('typed the wrong way round it is the same range', () => {
    expect(writtenKmRange({ distanceMinKm: 13, distanceMaxKm: 8 })).toEqual({ min: 8, max: 13 });
    expect(graded(day({ distanceMinKm: 13, distanceMaxKm: 8 }), 10.1).distance).toMatchObject({ status: 'on_target', plannedMin: 8000, plannedMax: 13000 });
  });

  // The step may hold the top with a pace: 13 km at 5:30 is 71 minutes, and the 8 km the coach allowed is 44.
  // Nobody gave this day a time.
  it('its short end is not too little time, when the time is only those kilometres at their pace', () => {
    const w = day({ steps: [step({ durationType: 'distance', durationValue: 13000, targetType: 'pace', targetPaceMinPerKm: 320, targetPaceMaxPerKm: 340 })] });
    for (const km of [8, 10.1, 13]) {
      const v = verdict(w, km);
      expect(v).toMatchObject({ score: 100, direction: 'on_target' });
      expect(v.metrics.find((m) => m.key === 'duration')).toMatchObject({ status: 'on_target', plannedMin: 4290, plannedMax: 4290 });
    }
    expect(verdict(w, 7).direction).toBe('too_short');
  });
});

describe('40–60 minutes', () => {
  const w = day({ distanceMinKm: undefined, distanceMaxKm: undefined, steps: [step({ durationType: 'time', durationValue: 2400, durationMaxValue: 3600 })] });
  it.each([[36, 'under'], [40, 'on_target'], [50, 'on_target'], [60, 'on_target'], [65, 'over']] as const)('%s minutes: %s', (min, status) => {
    expect(graded(w, 10, min * 6).duration).toMatchObject({ status, planned: 2400, plannedMax: 3600, written: true });
    const metric = verdict(w, 10, min * 6).metrics.find((m) => m.key === 'duration')!;
    expect(metric).toMatchObject({ status, plannedMin: 2400, plannedMax: 3600, written: true });
    expect(metric.deviation === 0).toBe(status === 'on_target');
  });
});

describe('what is not a written range keeps its tolerance', () => {
  it.each([[10.1, 'on_target'], [8.6, 'on_target'], [11.4, 'on_target'], [8.4, 'under'], [11.6, 'over']] as const)('one number, 10 km: %s km is %s', (km, status) => {
    for (const w of [day({ distanceMinKm: 10, distanceMaxKm: 10 }), day({ distanceMinKm: 10, distanceMaxKm: undefined })]) {
      expect(graded(w, km).distance.status).toBe(status);
      expect(graded(w, km).distance.written).toBeUndefined();
      expect(verdict(w, km).metrics.find((m) => m.key === 'distance')!.written).toBeUndefined();
      expect(plannedFacts(w)).not.toHaveProperty('plannedKmMin');
    }
  });

  it('one time, 40 minutes', () => {
    const w = day({ distanceMinKm: undefined, distanceMaxKm: undefined, steps: [step({ durationType: 'time', durationValue: 2400 })] });
    expect([35, 45, 47].map((min) => graded(w, 8, (min * 60) / 8).duration.status)).toEqual(['on_target', 'on_target', 'over']);
    expect(graded(w, 8).duration.written).toBeUndefined();
  });

  it('a range that is our own estimate, 60 minutes at 5:00–6:00', () => {
    const w = day({ distanceMinKm: undefined, distanceMaxKm: undefined, steps: [step({ durationType: 'time', durationValue: 3600, targetType: 'pace', targetPaceMinPerKm: 300, targetPaceMaxPerKm: 360 })] });
    const a = graded(w, 9, 400);
    expect(a.distance).toMatchObject({ status: 'on_target', plannedMin: 10000, plannedMax: 12000 });
    expect(a.distance.written).toBeUndefined();
    expect(plannedFacts(w)).not.toHaveProperty('plannedKmMin');
  });
});

it('next week in the week story has both ends, and one number when they are the same', () => {
  const week = (...w: ParsedWorkout[]) => nextWeekKm(buildWeekBreakdown({ workouts: w } as never));
  expect(week(day(), day({ dayOfWeek: 1, distanceMinKm: 10, distanceMaxKm: 10 }))).toEqual({ nextKm: 23, nextKmMin: 18 });
  expect(week(day({ distanceMinKm: 10, distanceMaxKm: 10 }))).toEqual({ nextKm: 10 });
  expect(nextWeekKm(null)).toEqual({ nextKm: null });
});

it('the day says when its range is the coach\'s: one session, two different ends', () => {
  const written = (w: ParsedWorkout[]) => buildWeekBreakdown({ workouts: w } as never).dailyDistances[4].written;
  expect(written([day()])).toBe(true);
  expect(written([day({ distanceMinKm: 10, distanceMaxKm: 10 })])).toBeUndefined();
  expect(written([day({ partIndex: 1, partCount: 2 }), day({ partIndex: 2, partCount: 2, name: 'ערב' })])).toBeUndefined();
});
