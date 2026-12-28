import { describe, expect, it } from 'vitest';
import type { GroupedWeeklyPlans, ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { applyUnifiedEditsToGroups, lanePaceFromNotes, mergeGroupsToUnified, splitIntoGroups, withoutEmptyPacks } from '@/lib/ai/splitGroups';
import { paceFromNotes, validateAndFixStep } from '@/lib/ai/parser';
import { unifyPacks } from '@/lib/plan-builder/from-packs';
import { packPaces } from '@/lib/plans/step-tree';
import { parsePaceCell, rowProblems, rowToStep, emptyRow } from '@/lib/web-admin/plan-table';

/** A pack with no pace, or with only one end of the range, must never come out with pack 1's. */
const step = (s: Partial<WorkoutStep>): WorkoutStep =>
  ({ order: 1, type: 'active', durationType: 'distance', durationValue: 6000, targetType: 'pace', ...s });
const day = (s: WorkoutStep): ParsedWorkout => ({ dayOfWeek: 2, name: 'שלישי', steps: [s] } as ParsedWorkout);
const week = (a: Partial<WorkoutStep>, b: Partial<WorkoutStep>, c: Partial<WorkoutStep>): GroupedWeeklyPlans =>
  ({ group1: { workouts: [day(step(a))] }, group2: { workouts: [day(step(b))] }, group3: { workouts: [day(step(c))] } });
/** What the web planner stores after any edit: open the week as one list, write it back to three. */
const saved = (g: GroupedWeeklyPlans) => {
  const out = applyUnifiedEditsToGroups(g, mergeGroupsToUnified(g));
  return [out.group1, out.group2, out.group3].map((p) => p.workouts[0].steps[0]);
};
const P1 = { targetPaceMinPerKm: 230, targetPaceMaxPerKm: 240 };
const P3 = { targetPaceMinPerKm: 250, targetPaceMaxPerKm: 260 };

describe('web planner: open and save', () => {
  it('a pack without a pace stays without one', () => {
    const [a, b, c] = saved(week({ ...P1, notes: '3:50-4:00' }, { targetType: 'no_target' }, { ...P3, notes: '4:10-4:20' }));
    expect(a).toMatchObject({ ...P1, notes: '3:50-4:00' });
    expect(b.targetPaceMinPerKm ?? null).toBeNull();
    expect(b.targetPaceMaxPerKm ?? null).toBeNull();
    expect(b.targetType).toBe('no_target');
    expect(b.notes ?? '').not.toContain('3:50');
    expect(c).toMatchObject({ ...P3, notes: '4:10-4:20' });
  });

  it('a pack with only the slow end keeps it, as it is stored', () => {
    const [, b] = saved(week({ ...P1, notes: '3:50-4:00' }, { targetPaceMaxPerKm: 275 }, { ...P3, notes: '4:10-4:20' }));
    expect([b.targetPaceMinPerKm, b.targetPaceMaxPerKm]).toEqual([undefined, 275]);
    expect(b.notes).toBeUndefined();
  });

  it('a pack keeps its pace when pack 1 has none', () => {
    const [a, b] = saved(week({ targetType: 'no_target' }, P3, P3));
    expect(a.targetPaceMinPerKm ?? null).toBeNull();
    expect(b).toMatchObject({ ...P3, targetType: 'pace' });
  });

  it('the same for heart rate', () => {
    const [a, b, c] = saved(week(
      { targetType: 'heart_rate', targetHrMinPct: 88, targetHrMaxPct: 93 },
      { targetType: 'no_target' },
      { targetType: 'heart_rate', targetHrMaxPct: 80 },
    ));
    expect(a).toMatchObject({ targetHrMinPct: 88, targetHrMaxPct: 93 });
    expect(b.targetHrMinPct ?? null).toBeNull();
    expect(b.targetType).toBe('no_target');
    expect([c.targetHrMinPct, c.targetHrMaxPct]).toEqual([undefined, 80]);
  });

  it('inside a repeat, and saving twice changes nothing more', () => {
    const rep = (s: Partial<WorkoutStep>) => ({ targetType: 'no_target' as const, repeatCount: 5, repeatSteps: [step(s)] });
    const g = week(rep(P1), rep({ targetType: 'no_target' }), rep(P3));
    const once = applyUnifiedEditsToGroups(g, mergeGroupsToUnified(g));
    expect(once.group2.workouts[0].steps[0].repeatSteps![0].targetPaceMinPerKm ?? null).toBeNull();
    expect(applyUnifiedEditsToGroups(once, mergeGroupsToUnified(once))).toEqual(once);
  });
});

describe('one list to three packs', () => {
  const split = (s: Partial<WorkoutStep>) => {
    const g = splitIntoGroups({ workouts: [day(step(s))] });
    return [g.group1, g.group2, g.group3].map((p) => p.workouts[0].steps[0]);
  };
  it('one pack has its own field, the other is read from the note', () => {
    const [, b, c] = split({ targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210, group3Pace: { min: 230, max: 230 }, notes: '3:30 (3:40) ((3:50))' });
    expect(b.targetPaceMinPerKm).toBe(220);
    expect(c.targetPaceMinPerKm).toBe(230);
  });
  it('an empty heart rate from the plan reader does not turn a pace step into a heart rate one', () => {
    const none = { min: null, max: null } as unknown as { min: number; max: number };
    const [, b] = split({ ...P1, group2Pace: { min: 240, max: 250 }, group3Pace: { min: 250, max: 260 }, group2HeartRate: none, group3HeartRate: none });
    expect(b).toMatchObject({ targetType: 'pace', targetPaceMinPerKm: 240 });
  });
  it('one pace written for everybody is still everybody\'s', () => {
    expect(split(P1).map((s) => [s.targetPaceMinPerKm, s.targetPaceMaxPerKm])).toEqual([[230, 240], [230, 240], [230, 240]]);
  });
});

describe('an empty pace from the plan reader means nothing was written', () => {
  const none = { min: null, max: null } as unknown as { min: number; max: number };
  const twice = (g: GroupedWeeklyPlans) => {
    const once = applyUnifiedEditsToGroups(g, mergeGroupsToUnified(g));
    return [once, applyUnifiedEditsToGroups(once, mergeGroupsToUnified(once))];
  };
  const steps = (g: GroupedWeeklyPlans) => [g.group1, g.group2, g.group3].map((p) => {
    const s = p.workouts[0].steps[0];
    const t = s.repeatSteps?.[0] ?? s;
    return [t.targetType, t.targetPaceMinPerKm ?? null, t.targetPaceMaxPerKm ?? null, t.notes ?? null];
  });
  const empty = { group2Pace: none, group3Pace: none, group2HeartRate: none, group3HeartRate: none };
  const same = [['pace', 210, 210, '3:30'], ['pace', 210, 210, '3:30'], ['pace', 210, 210, '3:30']];
  const three = [['pace', 210, 210, '3:30'], ['pace', 220, 220, '3:40'], ['pace', 230, 230, '3:50']];
  const P = { targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210 };

  it.each([['3:30', same], ['3:30 (3:40) ((3:50))', three]])('note "%s", alone and inside a repeat', (notes, want) => {
    for (const s of [step({ ...P, ...empty, notes }), step({ targetType: 'no_target', repeatCount: 5, repeatSteps: [step({ ...P, ...empty, notes })] })]) {
      const g = splitIntoGroups({ workouts: [day(s)] });
      for (const x of [g, ...twice(g)]) expect(steps(x)).toEqual(want);
      // The reader's own answer, before it is stored or shown.
      expect(JSON.stringify(validateAndFixStep(s))).not.toContain('null');
      // The same week stored as one list, edited in the planner.
      expect(steps(applyUnifiedEditsToGroups(g, withoutEmptyPacks({ workouts: [day(s)] })))).toEqual(want);
    }
  });

  it.each([
    ['heart rate', { targetType: 'heart_rate', targetHrMinPct: 80, targetHrMaxPct: 85 }, { targetType: 'heart_rate' }],
    ['pace, words in the note', { ...P, notes: '3:30 קל' }, { notes: '3:30 קל' }],
    ['pace, no note', P, {}],
    ['pace, stored as heart rate with no numbers', P, { targetType: 'heart_rate' }],
  ] as [string, Partial<WorkoutStep>, Partial<WorkoutStep>][])('a week stored before this, one value for all (%s)', (_n, first, blank) => {
    for (const x of twice(week(first, blank, blank))) {
      expect(x.group2).toEqual(x.group1);
      expect(x.group3).toEqual(x.group1);
      expect(x.group1.workouts[0].steps[0]).toMatchObject(first);
    }
  });

  it('a stored pack with an unreadable pace in its note gets none', () => {
    for (const first of [{ ...P, notes: '3:30' }, { ...P, notes: '3:30 קל' }]) {
      for (const x of twice(week(first, first, { notes: '4:75' }))) expect(steps(x)[2].slice(1, 3)).toEqual([null, null]);
    }
  });

  it('a stored pack whose pace is only in its own note gets that pace', () => {
    const g = week({ ...P, notes: '3:30' }, { notes: '3:40' }, { targetPaceMinPerKm: 230, targetPaceMaxPerKm: 230, notes: '3:50' });
    for (const x of twice(g)) expect(steps(x)).toEqual(three);
    expect(unifyPacks(g)).toBe('differ');
  });
});

it('"4:75" in a note is no pace', () => {
  for (const n of ['4:75', '4:30-4:75', '4:75-5:00']) {
    expect(lanePaceFromNotes(n, 1)).toBeNull();
    expect(paceFromNotes(n)).toBeNull();
  }
  expect(lanePaceFromNotes('3:30 (3:40) ((4:75))', 2)).toEqual({ min: 220, max: 220 });
  expect(lanePaceFromNotes('3:30 (3:40) ((4:75))', 3)).toBeNull();
  const g = splitIntoGroups({ workouts: [day(step({ targetPaceMinPerKm: 210, targetPaceMaxPerKm: 210, notes: '3:30 (3:40) ((4:75))' }))] });
  const c = [g.group3.workouts[0].steps[0], saved(g)[2]]; // as split, and after a save: no pace, the words kept
  for (const s of c) expect([s.targetPaceMinPerKm ?? null, s.notes]).toEqual([null, '4:75']);
  expect(lanePaceFromNotes('4:30-4:45', 3)).toEqual({ min: 270, max: 285 });
});

describe('the builder and the table', () => {
  it('the builder still refuses a week where one pack has no pace', () => {
    expect(unifyPacks(week(P1, {}, P3))).toBe('differ');
    expect(unifyPacks(week(P1, { targetType: 'no_target' }, P3))).toBe('differ');
    expect(unifyPacks(week({ targetType: 'no_target' }, P3, P3))).toBe('differ');
    expect(unifyPacks(week(P1, { targetPaceMaxPerKm: 275 }, P3))).toBe('differ');
  });
  it('the pace editor never gets an empty pace to write back as 0:00', () => {
    const [unified] = mergeGroupsToUnified(week(P1, { targetType: 'no_target' }, P3)).workouts[0].steps;
    // Pack 2 has none, and says so: not 0:00, and not pack 1's.
    expect(packPaces(unified)).toEqual([{ min: 230, max: 240 }, null, { min: 250, max: 260 }]);
  });
  it('a cell with only one other pack keeps that pack\'s pace', () => {
    const b = (n: number) => ({ min: n, max: n });
    expect(parsePaceCell('3:30 (3:40)')).toEqual({ g1: b(210), g2: b(220), g3: b(210) });
    expect(parsePaceCell('3:30 ((3:50))')).toEqual({ g1: b(210), g2: b(210), g3: b(230) });
    expect(parsePaceCell('4:15-4:25 ((4:35-4:45))').g3).toEqual({ min: 275, max: 285 });
    const bad = { ...emptyRow(2, 'x'), pace: '3:30 ((4:75))' };
    expect(rowProblems(bad)).toContain('pace');
    expect(rowToStep(bad, 1)).toMatchObject({ targetType: 'no_target', notes: '3:30 ((4:75))' });
    const s = rowToStep({ ...emptyRow(2, 'x'), type: 'active', duration: '6000', pace: '3:30 ((3:50))' }, 1);
    expect(s).toMatchObject({ targetPaceMinPerKm: 210, group2Pace: b(210), group3Pace: b(230) });
  });
});
