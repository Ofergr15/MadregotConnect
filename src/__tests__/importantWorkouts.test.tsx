// @vitest-environment happy-dom
// The "אימון חשוב" switch of the plan entry (items 159, 161): which are on from the start, only for a new week, and that one tap
// writes the mark in every pack and nothing else. Synthetic data.
import { cleanup, fireEvent, render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import he from '../../messages/he.json';
import { ImportantWorkouts, keepMark } from '@/app/(app)/dashboard/plan/new/ImportantWorkouts';
import { isTogether, withPresetMarks } from '@/lib/plans/preset-marks';
import { workoutVersion } from '@/lib/plan-builder/week-version';
import { canonical, workoutContent } from '@/lib/plan-builder/workout-content';
import { markedDaysOf } from '@/lib/quality-session/plan-days';
import { applyUnifiedEditsToGroups, mergeGroupsToUnified, putWorkout, splitIntoGroups } from '@/lib/ai/splitGroups';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';

afterEach(cleanup);
const step = (km: number, over: Partial<WorkoutStep> = {}) => ({ order: 1, type: 'active', durationType: 'distance', durationValue: km * 1000, targetType: 'no_target', ...over }) as WorkoutStep;
const easy = (dayOfWeek: number, name = 'ריצה קלה', km = 8) => ({ dayOfWeek, name, steps: [step(km)] }) as ParsedWorkout;
const reps = { dayOfWeek: 2, name: 'אינטרוולים', steps: [step(2, { type: 'warmup' }), { order: 2, type: 'repeat', durationType: 'lap_button', targetType: 'no_target', repeatCount: 6, repeatSteps: [step(1, { type: 'interval', targetType: 'pace', targetPaceMinPerKm: 220, targetPaceMaxPerKm: 225 }), step(0.4, { type: 'recovery' })] }] } as unknown as ParsedWorkout;
const units = { km: 'ק״מ', m: 'מ׳', sec: 'שנ׳', min: 'דק׳' };
const WEEK = [easy(0), reps, easy(6, 'ריצה ארוכה', 18)];

describe('what is on from the start', () => {
  it('intervals and the group day are on, easy is off, each one explicit', () => {
    expect(withPresetMarks(WEEK, [6]).map((w) => w.important)).toEqual([false, true, true]);
    expect(withPresetMarks(WEEK, []).map((w) => w.important)).toEqual([false, true, false]);
  });
  it('a choice that was made stays', () => {
    expect(withPresetMarks([{ ...reps, important: false }], [2])[0].important).toBe(false);
  });
  it('of two workouts on a group day only the first that is not optional is together', () => {
    const day = [{ ...easy(6), optional: true }, easy(6), easy(6)];
    expect(day.map((_, i) => isTogether(day, i, [6]))).toEqual([false, true, false]);
  });
  it('an edit that does not know the mark keeps it; an old workout gets none; a new one gets its starting one', () => {
    const before = [{ ...easy(0), important: true }, reps];
    expect(keepMark(before, 0, easy(0, 'שם אחר'), []).important).toBe(true);
    expect('important' in keepMark(before, 1, { ...reps, name: 'x' }, [])).toBe(false);
    expect(keepMark(before, 2, easy(5), []).important).toBe(false);
    expect(keepMark(before, 2, easy(5), [5]).important).toBe(true);
    expect(keepMark([], 0, reps, []).important).toBe(true); // an empty week starts with its marks
  });
  it('a workout added to an old week without marks leaves the week without marks: its quality days stay as they were', () => {
    const next = putWorkout(WEEK, 3, keepMark(WEEK, 3, easy(4), [4]));
    expect(next).toHaveLength(4);
    expect(next.some((w) => 'important' in w)).toBe(false);
    expect(markedDaysOf([next])).toBeUndefined();
  });
  it('the week read again: the coach\'s marks stay, also on an edited or moved workout; only a new one gets a starting mark', () => {
    const before = [{ ...easy(0), important: true }, { ...reps, important: false }, { ...easy(6, 'ריצה ארוכה', 18), important: true }];
    const again = [easy(0, 'ריצה קלה', 10), reps, easy(5, 'ריצה ארוכה', 18), { ...reps, dayOfWeek: 4, name: 'אינטרוולים קצרים' }];
    expect(withPresetMarks(again, [], before).map((w) => w.important)).toEqual([true, false, true, true]);
    expect(withPresetMarks(again, [], WEEK).map((w) => w.important)).toEqual([false, true, false, true]); // no marks before: as a new week
    // A week from the database has its keys in another order: a workout that moved to another day is still the same one.
    const turned = (v: unknown): unknown => (Array.isArray(v) ? v.map(turned) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v);
    const stored = turned([{ ...easy(0), important: true }, { ...reps, important: false }]) as ParsedWorkout[];
    expect(withPresetMarks([easy(1), { ...reps, dayOfWeek: 3 }], [], stored).map((w) => w.important)).toEqual([true, false]);
    // Another workout in the same place is a new one.
    expect(withPresetMarks([{ ...reps, dayOfWeek: 0 }], [], [{ ...easy(0), important: false }])[0].important).toBe(true);
  });
});

it('the page and the server mean the same by "the same workout"', () => {
  const base = { ...easy(0), workoutName: 'a', description: 'b', distanceMinKm: 5, distanceMaxKm: 6 } as ParsedWorkout;
  const page = (w: ParsedWorkout) => canonical(workoutContent(w));
  const others: Array<Partial<ParsedWorkout>> = [{ dayOfWeek: 3 }, { workoutKey: 'k' }, { expectedDistanceM: 1 }, { name: 'x' }, { workoutName: 'x' }, { description: 'x' }, { steps: [step(9)] }, { distanceMinKm: 4 }, { distanceMaxKm: 7 }, { optional: true }, { optional: false }];
  const differs = (of: (w: ParsedWorkout) => string) => others.map((o) => of({ ...base, ...o } as ParsedWorkout) !== of(base));
  expect(differs(page)).toEqual(differs(workoutVersion));
  expect(differs(page)).toEqual([false, false, false, true, true, true, true, true, true, true, false]);
});

it('one tap: the mark in every pack, and nothing else in the week', () => {
  const grouped = splitIntoGroups({ workouts: WEEK } as never);
  const one = mergeGroupsToUnified(grouped);
  const onMark = vi.fn();
  const ui = render(<NextIntlClientProvider locale="he" messages={he}><ImportantWorkouts workouts={one.workouts} teamDays={[6]} units={units} onMark={onMark} /></NextIntlClientProvider>);
  const text = ui.container.textContent!;
  for (const s of ['אילו אימונים חשובים השבוע?', 'סיכום לצוות בבוקר שאחרי', '8 ק״מ', '6 × ', 'קבוצתי']) expect(text).toContain(s);
  const switches = ui.getAllByRole('switch');
  // A saved week without marks: nothing is on by itself.
  expect(switches.map((s) => s.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
  fireEvent.click(switches[1]);
  const [index, workout] = onMark.mock.calls[0] as [number, ParsedWorkout];
  const next = applyUnifiedEditsToGroups(grouped, { ...one, workouts: putWorkout(one.workouts, index, workout) }, one, { index });
  for (const g of ['group1', 'group2', 'group3'] as const) {
    expect(next[g].workouts.map((w) => w.important)).toEqual([undefined, true, undefined]);
    expect(next[g].workouts.map(({ important: _mark, ...w }) => w)).toEqual(grouped[g].workouts);
  }
});
